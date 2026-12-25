package deploy

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// cosignPublicKey verifies the images CI signed with the project key (secret COSIGN_PRIVATE_KEY).
//
//go:embed cosign.pub
var cosignPublicKey []byte

// CosignImage runs cosign when it is not installed on the deploy host.
const CosignImage = "ghcr.io/sigstore/cosign/cosign:v3.1.7@sha256:14c59b6bf8c81a92558aef3628978860e0ca4997797cff8d1bb363d61266134d"

// LocalRegistry names images built on the deploy host itself (never pulled, never signed).
const LocalRegistry = "local"

var digestPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// Verifier checks the cosign signatures of a release before it is rolled out. The images
// are signed with the project key and no public transparency log (private repository).
type Verifier struct {
	Run Runner
	// Cosign is the cosign binary; empty: CosignImage through Docker.
	Cosign string
	Docker string
	// KeyFile is a PEM public key; empty: the key built into zero7ctl.
	KeyFile string
	Log     io.Writer
	// Detail gets a line per verified image with its digest; nil: only the summary in Log.
	Detail io.Writer
}

// FindCosign returns the cosign binary on PATH, or "" to use the container image.
func FindCosign() string {
	p, err := exec.LookPath("cosign")
	if err != nil {
		return ""
	}
	return p
}

// Verify checks every image of the release and returns the release pinned to the verified
// digests, so the rollout cannot pick up a tag that was moved after the check.
func (v Verifier) Verify(ctx context.Context, rel Release) (Release, error) {
	if err := rel.Validate(); err != nil {
		return rel, err
	}
	key, cleanup, err := v.keyFile()
	if err != nil {
		return rel, err
	}
	defer cleanup()
	pinned := Release{Registry: rel.Registry, Tag: rel.Tag, Digests: map[string]string{}}
	detail := v.Detail
	if detail == nil {
		detail = io.Discard
	}
	for _, img := range Images {
		ref := rel.Registry + "/" + img + ":" + rel.Tag
		out, err := v.Run.Run(ctx, v.command(key, ref, rel.Tag))
		if err != nil {
			return rel, fmt.Errorf("signature of %s not valid: %w", ref, err)
		}
		digest, err := verifiedDigest(out)
		if err != nil {
			return rel, fmt.Errorf("signature of %s: %w", ref, err)
		}
		if want := rel.Digests[img]; want != "" && want != digest {
			return rel, fmt.Errorf("signature of %s is for %s, want %s", ref, digest, want)
		}
		pinned.Digests[img] = digest
		fmt.Fprintf(detail, "-> signature ok: %s@%s\n", ref, digest)
	}
	fmt.Fprintf(v.Log, "-> signatures ok: %d images of %s\n", len(Images), rel.Tag)
	return pinned, nil
}

// VerifyBlob checks a file that CI signed with the project key (cosign sign-blob --bundle),
// such as the checksums of a zero7ctl release.
func (v Verifier) VerifyBlob(ctx context.Context, file, sigBundle string) error {
	key, cleanup, err := v.keyFile()
	if err != nil {
		return err
	}
	defer cleanup()
	if file, err = filepath.Abs(file); err != nil {
		return err
	}
	if sigBundle, err = filepath.Abs(sigBundle); err != nil {
		return err
	}
	args := []string{"verify-blob", "--key", key, "--bundle", sigBundle, "--rekor-threshold=0", "--timestamp-threshold=0", file}
	cmd := Cmd{Name: v.Cosign, Args: args}
	if v.Cosign == "" {
		run := append(v.containerArgs(), "-v", key+":/cosign.pub:ro", "-v", file+":/blob:ro",
			"-v", sigBundle+":/blob.sigstore.json:ro", CosignImage)
		cmd = Cmd{Name: v.Docker, Args: append(run, "verify-blob", "--key", "/cosign.pub", "--bundle",
			"/blob.sigstore.json", "--rekor-threshold=0", "--timestamp-threshold=0", "/blob")}
	}
	cmd.Quiet = true
	if _, err := v.Run.Run(ctx, cmd); err != nil {
		return fmt.Errorf("signature of %s not valid: %w", filepath.Base(file), err)
	}
	fmt.Fprintf(v.Log, "-> signature ok: %s\n", filepath.Base(file))
	return nil
}

// keyFile returns the public key as a file: KeyFile, or the built-in key in a temporary file.
func (v Verifier) keyFile() (string, func(), error) {
	if v.KeyFile != "" {
		p, err := filepath.Abs(v.KeyFile)
		return p, func() {}, err
	}
	f, err := os.CreateTemp("", "zero7-cosign-*.pub")
	if err != nil {
		return "", nil, err
	}
	cleanup := func() { _ = os.Remove(f.Name()) }
	_, werr := f.Write(cosignPublicKey)
	if err := errors.Join(werr, f.Close()); err != nil {
		cleanup()
		return "", nil, fmt.Errorf("write public key: %w", err)
	}
	// Docker needs an absolute source for the bind mount (TMPDIR may be relative).
	p, err := filepath.Abs(f.Name())
	if err != nil {
		cleanup()
		return "", nil, err
	}
	return p, cleanup, nil
}

// containerArgs starts the cosign container: read-only, no privileges, as the calling user.
func (v Verifier) containerArgs() []string {
	run := []string{"run", "--rm", "--read-only", "--tmpfs", "/tmp", "-e", "HOME=/tmp",
		"--security-opt", "no-new-privileges"}
	if runtime.GOOS != "windows" {
		// The registry login (~/.docker/config.json) is readable only by its owner.
		run = append(run, "--user", fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()))
	}
	return run
}

// commitPattern: a full commit SHA tag, whose signature must name that commit.
var commitPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)

func (v Verifier) command(key, ref, tag string) Cmd {
	args := []string{"verify", "--key", key, "--rekor-threshold=0", "--timestamp-threshold=0", "--output", "json"}
	if commitPattern.MatchString(tag) {
		// CI signs with the commit it built: a SHA tag moved to another signed build fails.
		args = append(args, "-a", "commit="+tag)
	}
	args = append(args, ref)
	if v.Cosign != "" {
		return Cmd{Name: v.Cosign, Args: args, Quiet: true}
	}
	run := append(v.containerArgs(), "-v", key+":/cosign.pub:ro")
	host, _, _ := strings.Cut(ref, "/")
	if dir := dockerConfigDir(host); dir != "" {
		run = append(run, "-v", dir+":/docker:ro", "-e", "DOCKER_CONFIG=/docker")
	}
	args[2] = "/cosign.pub"
	run = append(run, CosignImage)
	return Cmd{Name: v.Docker, Args: append(run, args...), Quiet: true}
}

// dockerConfigDir is the docker CLI configuration for the cosign container, or "" when the
// login for host lives in a credential helper.
func dockerConfigDir(host string) string {
	dir := os.Getenv("DOCKER_CONFIG")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		dir = filepath.Join(home, ".docker")
	}
	// DOCKER_CONFIG is the operator's own setting, as for the docker CLI.
	data, err := os.ReadFile(filepath.Join(dir, "config.json")) //nolint:gosec // G703: trusted local path
	if err != nil {
		return ""
	}
	// Docker Desktop keeps logins in the system keychain (credsStore osxkeychain, wincred,
	// desktop; or a credHelpers entry for the registry): the helper does not exist in the
	// cosign container, and cosign would fail even for public images. Then cosign runs without
	// the login; a private registry needs cosign installed on the host (--cosign) for the keychain.
	var cfg struct {
		CredsStore  string            `json:"credsStore"`
		CredHelpers map[string]string `json:"credHelpers"`
	}
	if json.Unmarshal(data, &cfg) != nil || cfg.CredsStore != "" || cfg.CredHelpers[host] != "" {
		return ""
	}
	return dir
}

// verifiedDigest reads the image digest from the payloads cosign verified.
func verifiedDigest(out []byte) (string, error) {
	var payloads []struct {
		Critical struct {
			Image struct {
				Digest string `json:"docker-manifest-digest"`
			} `json:"image"`
		} `json:"critical"`
	}
	if err := json.Unmarshal(out, &payloads); err != nil {
		return "", fmt.Errorf("unexpected cosign output: %w", err)
	}
	digest := ""
	for _, p := range payloads {
		d := p.Critical.Image.Digest
		if !digestPattern.MatchString(d) || (digest != "" && d != digest) {
			return "", fmt.Errorf("unexpected digest %q", d)
		}
		digest = d
	}
	if digest == "" {
		return "", fmt.Errorf("no signature")
	}
	return digest, nil
}
