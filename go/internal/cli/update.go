package cli

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/deploy"
)

type updateOptions struct {
	version string
	noStack bool
}

// Release sources; replaced in tests.
var (
	releaseAPI   = "https://api.github.com/repos/benascode/zero-7/releases"
	downloadBase = "https://github.com/benascode/zero-7/releases/download"
	httpClient   = &http.Client{Timeout: 10 * time.Minute}
	executable   = os.Executable
)

const (
	checksumsFile = "checksums.txt"
	// Signature of checksumsFile (cosign sign-blob --bundle) with the project key.
	checksumsSig = checksumsFile + ".sigstore.json"
	// "<version> <commit>": listed in the signed checksums, so the files of an older release
	// cannot pass for the requested one.
	versionFile = "version.txt"
	maxBinary   = 256 << 20
	maxMeta     = 1 << 20
)

var versionPattern = regexp.MustCompile(`^v[0-9]+\.[0-9]+\.[0-9]+$`)

// assetName is the release file of zero7ctl for a platform.
func assetName(goos, goarch string) string {
	name := "zero7ctl-" + goos + "-" + goarch
	if goos == "windows" {
		name += ".exe"
	}
	return name
}

func newUpdateCmd(o *options, stdout, stderr io.Writer) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "update",
		Short: "Replace zero7ctl with the latest release (signature checked), then update the stack",
		Long: "Downloads the release for this platform from GitHub, checks the signed checksums with the\n" +
			"project key built in and replaces this program. A stack set up with compose init is then\n" +
			"updated to the new release (compose up of the new zero7ctl).",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error { return runUpdate(c.Context(), o, stdout, stderr) },
	}
	cmd.Flags().StringVar(&o.upd.version, "version", "", "install this release, e.g. v1.2.0 (default: the latest)")
	cmd.Flags().BoolVar(&o.upd.noStack, "no-stack", false, "replace zero7ctl only, leave the stack as it is")
	cmd.Flags().BoolVar(&o.force, "force", false, "install even when this version is already running")
	cmd.Flags().StringVar(&o.docker, "docker", "docker", "docker binary (runs cosign when it is not installed)")
	cmd.Flags().StringVar(&o.cosign, "cosign", "", "cosign binary (default: from PATH, else the pinned cosign image through docker)")
	cmd.Flags().StringVar(&o.envFile, "env-file", "", "settings file of the stack to update (default: docker-compose/.env of the stack)")
	return cmd
}

func runUpdate(ctx context.Context, o *options, stdout, stderr io.Writer) error {
	tag := o.upd.version
	if tag == "" {
		var err error
		if tag, err = latestRelease(ctx); err != nil {
			return err
		}
	}
	if !versionPattern.MatchString(tag) {
		return fmt.Errorf("release %q is not a version like v1.2.3", tag)
	}
	if tag == Version && !o.force {
		fmt.Fprintf(stdout, "zero7ctl %s is the latest release\n", Version)
		return nil
	}
	// "latest" never goes back (a replayed older release); --version may.
	if o.upd.version == "" && versionPattern.MatchString(Version) && olderVersion(tag, Version) {
		return fmt.Errorf("the latest release %s is older than this zero7ctl %s (use --version to go back)", tag, Version)
	}
	exe, err := executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}
	useSudo := false
	if err := checkWritable(filepath.Dir(exe)); err != nil {
		// A folder of root (/usr/local/bin, as the README installs it): the new program goes in
		// with sudo, which asks for the password on the terminal.
		if sudo := findSudo(); sudo == "" || !isTerminal(os.Stdin) {
			hint := fmt.Sprintf("install %s with the install command of the README instead, downloading %s/%s/%s",
				tag, downloadBase, tag, assetName(runtime.GOOS, runtime.GOARCH))
			if !o.upd.noStack {
				hint += ", then run the same zero7ctl compose up as before to move the stack to it"
			}
			return fmt.Errorf("cannot replace %s: %w\n%s", exe, err, hint)
		}
		useSudo = true
	}
	dir, err := os.MkdirTemp("", "zero7ctl-update-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	asset := assetName(runtime.GOOS, runtime.GOARCH)
	fmt.Fprintf(stdout, "-> download zero7ctl %s (%s)\n", tag, asset)
	for _, f := range []struct {
		name  string
		limit int64
	}{{checksumsFile, maxMeta}, {checksumsSig, maxMeta}, {versionFile, maxMeta}, {asset, maxBinary}} {
		if err := download(ctx, downloadBase+"/"+tag+"/"+f.name, filepath.Join(dir, f.name), f.limit); err != nil {
			return err
		}
	}
	cosign := o.cosign
	if cosign == "" {
		cosign = deploy.FindCosign()
	}
	v := deploy.Verifier{Run: runner(stderr), Cosign: cosign, Docker: o.docker, Log: stdout}
	if err := v.VerifyBlob(ctx, filepath.Join(dir, checksumsFile), filepath.Join(dir, checksumsSig)); err != nil {
		return err
	}
	sums, err := os.ReadFile(filepath.Join(dir, checksumsFile))
	if err != nil {
		return err
	}
	for _, name := range []string{versionFile, asset} {
		want, err := checksumOf(sums, name)
		if err != nil {
			return err
		}
		if got, err := fileSHA256(filepath.Join(dir, name)); err != nil {
			return err
		} else if got != want {
			return fmt.Errorf("%s: checksum %s, signed %s", name, got, want)
		}
	}
	ver, err := os.ReadFile(filepath.Join(dir, versionFile))
	if err != nil {
		return err
	}
	if f := strings.Fields(string(ver)); len(f) != 2 || f[0] != tag {
		return fmt.Errorf("the signed files are of release %q, not %s", strings.TrimSpace(string(ver)), tag)
	}
	if useSudo {
		fmt.Fprintf(stdout, "-> %s belongs to root: installing with sudo (it may ask for your password)\n", filepath.Dir(exe))
		if err := sudoInstall(ctx, filepath.Join(dir, asset), exe); err != nil {
			return fmt.Errorf("replace %s with sudo: %w", exe, err)
		}
	} else if err := replaceExecutable(exe, filepath.Join(dir, asset)); err != nil {
		return fmt.Errorf("replace %s: %w", exe, err)
	}
	fmt.Fprintf(stdout, "zero7ctl %s -> %s (%s)\n", Version, tag, exe)

	if o.upd.noStack {
		return nil
	}
	if !bundleAvailable() {
		// A development build works on a repository: its stack files are not the release's.
		fmt.Fprintln(stdout, "development build: stack not updated (run zero7ctl compose up from a stack directory)")
		return nil
	}
	s, err := composeStack(o, stderr)
	if errors.Is(err, errNoStack) {
		return nil // only clusters, no compose stack on this computer
	}
	if err != nil {
		return err
	}
	if _, err := os.Stat(s.EnvPath()); errors.Is(err, os.ErrNotExist) && o.envFile == "" {
		return nil // no stack set up here
	} else if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> update the stack")
	// The new program, on the same stack.
	args := []string{"--root", filepath.Dir(s.Dir), "compose", "up", "--docker", o.docker}
	if o.envFile != "" {
		args = append(args, "--env-file", o.envFile)
	}
	if o.cosign != "" {
		args = append(args, "--cosign", o.cosign)
	}
	if err := stream(ctx, deploy.Cmd{Name: exe, Args: args}, stdout, stderr); err != nil {
		return fmt.Errorf("zero7ctl is updated, the stack is not (%w): run zero7ctl compose up", err)
	}
	return nil
}

func latestRelease(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releaseAPI+"/latest", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "zero7ctl/"+Version)
	resp, err := httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("latest release: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("latest release: %s", resp.Status)
	}
	var out struct {
		TagName string `json:"tag_name"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return "", fmt.Errorf("latest release: %w", err)
	}
	return out.TagName, nil
}

func download(ctx context.Context, url, dst string, limit int64) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "zero7ctl/"+Version)
	resp, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("download %s: %w", filepath.Base(dst), err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("download %s: %s", filepath.Base(dst), resp.Status)
	}
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	n, cerr := io.Copy(f, io.LimitReader(resp.Body, limit+1))
	if err := errors.Join(cerr, f.Close()); err != nil {
		return fmt.Errorf("download %s: %w", filepath.Base(dst), err)
	}
	if n > limit {
		return fmt.Errorf("download %s: larger than %d bytes", filepath.Base(dst), limit)
	}
	return nil
}

// olderVersion reports whether a is older than b (both vX.Y.Z).
func olderVersion(a, b string) bool {
	pa, pb := strings.Split(a[1:], "."), strings.Split(b[1:], ".")
	for i := range 3 {
		x, _ := strconv.Atoi(pa[i])
		y, _ := strconv.Atoi(pb[i])
		if x != y {
			return x < y
		}
	}
	return false
}

// checksumOf finds a file in sha256sum output ("<hex>  <name>").
func checksumOf(sums []byte, name string) (string, error) {
	sc := bufio.NewScanner(bytes.NewReader(sums))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == name && len(f[0]) == 64 {
			if _, err := hex.DecodeString(f[0]); err == nil {
				return strings.ToLower(f[0]), nil
			}
		}
	}
	if err := sc.Err(); err != nil {
		return "", err
	}
	return "", fmt.Errorf("no checksum for %s in the release", name)
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// Replaced in tests.
var (
	// findSudo returns the sudo binary ("" on Windows or without sudo).
	findSudo = func() string {
		if runtime.GOOS == "windows" {
			return ""
		}
		p, err := exec.LookPath("sudo")
		if err != nil {
			return ""
		}
		return p
	}
	// sudoInstall copies the verified program over exe as root: install(1) writes a new file
	// and renames it, so the running program is not changed in place.
	sudoInstall = func(ctx context.Context, src, exe string) error {
		cmd := exec.CommandContext(ctx, findSudo(), "install", "-m", "0755", src, exe)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		return cmd.Run()
	}
)

// checkWritable reports early whether a new program can be put into dir, so an install in a
// folder of root (/usr/local/bin) fails before the download and with a hint.
func checkWritable(dir string) error {
	f, err := os.CreateTemp(dir, ".zero7ctl-write-check-*")
	if err != nil {
		return err
	}
	return errors.Join(f.Close(), os.Remove(f.Name()))
}

// replaceExecutable puts src in place of exe. The copy is written next to exe first, so the
// rename is atomic; Windows cannot replace a running program, so the old one moves aside.
func replaceExecutable(exe, src string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(exe), "."+filepath.Base(exe)+".new-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, werr := tmp.Write(data)
	if err := errors.Join(werr, tmp.Chmod(0o755), tmp.Close()); err != nil {
		return err
	}
	if runtime.GOOS != "windows" {
		return os.Rename(tmp.Name(), exe)
	}
	old := exe + ".old"
	_ = os.Remove(old) // left by the previous update; the running program may still hold it
	if err := os.Rename(exe, old); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), exe); err != nil {
		return errors.Join(err, os.Rename(old, exe))
	}
	return nil
}
