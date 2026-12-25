package cli

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
)

func fakeReleases(t *testing.T, binary, signedSum string) string {
	return fakeReleasesOf(t, binary, signedSum, "v9.9.9 "+testCommit+"\n")
}

func fakeReleasesOf(t *testing.T, binary, signedSum, version string) string {
	t.Helper()
	asset := assetName(runtime.GOOS, runtime.GOARCH)
	mux := http.NewServeMux()
	mux.HandleFunc("/releases/latest", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"tag_name":"v9.9.9"}`)
	})
	mux.HandleFunc("/download/v9.9.9/"+checksumsFile, func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, "%s  zero7ctl-plan9-amd64\n%s  %s\n%s  %s\n", strings.Repeat("0", 64), signedSum, asset, sum(version), versionFile)
	})
	mux.HandleFunc("/download/v9.9.9/"+versionFile, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, version)
	})
	mux.HandleFunc("/download/v9.9.9/"+checksumsSig, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, "{}")
	})
	mux.HandleFunc("/download/v9.9.9/"+asset, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, binary)
	})
	srv := httptest.NewTLSServer(mux)
	t.Cleanup(srv.Close)
	oldAPI, oldBase, oldClient, oldExe, oldRunner := releaseAPI, downloadBase, httpClient, executable, runner
	t.Cleanup(func() {
		releaseAPI, downloadBase, httpClient, executable, runner = oldAPI, oldBase, oldClient, oldExe, oldRunner
	})
	releaseAPI, downloadBase, httpClient = srv.URL+"/releases", srv.URL+"/download", srv.Client()
	exe := filepath.Join(t.TempDir(), "zero7ctl")
	if err := os.WriteFile(exe, []byte("old"), 0o700); err != nil { //nolint:gosec // G306: test program
		t.Fatal(err)
	}
	executable = func() (string, error) { return exe, nil }
	return exe
}

func sum(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

func TestUpdateReplacesTheProgramAfterTheSignatureCheck(t *testing.T) {
	exe := fakeReleases(t, "new program", sum("new program"))
	rec := &recorder{}
	runner = func(io.Writer) deploy.Runner { return rec }
	out, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign")
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	if got, _ := os.ReadFile(exe); string(got) != "new program" {
		t.Fatalf("program = %q", got)
	}
	if st, _ := os.Stat(exe); runtime.GOOS != "windows" && st.Mode().Perm() != 0o755 {
		t.Errorf("mode %v", st.Mode())
	}
	if len(rec.calls) != 1 || rec.calls[0].Name != "/usr/bin/cosign" || rec.calls[0].Args[0] != "verify-blob" {
		t.Errorf("signature check %v", rec.calls)
	}
	// Windows keeps the old program as .old until the next update.
	if entries, _ := os.ReadDir(filepath.Dir(exe)); runtime.GOOS != "windows" && len(entries) != 1 {
		t.Errorf("files left next to the program: %v", entries)
	}
}

func TestUpdateRefusesAChangedProgram(t *testing.T) {
	exe := fakeReleases(t, "tampered", sum("new program"))
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	if _, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign"); code == 0 || !strings.Contains(errOut, "checksum") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("program replaced: %q", got)
	}
}

func TestUpdateRefusesAnInvalidSignature(t *testing.T) {
	exe := fakeReleases(t, "new program", sum("new program"))
	runner = func(io.Writer) deploy.Runner { return failing{} }
	if _, _, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign"); code == 0 {
		t.Fatal("accepted")
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("program replaced: %q", got)
	}
}

func TestUpdateKeepsTheLatestRelease(t *testing.T) {
	exe := fakeReleases(t, "new program", sum("new program"))
	old := Version
	t.Cleanup(func() { Version = old })
	Version = "v9.9.9"
	out, _, code := run(t, "update")
	if got, _ := os.ReadFile(exe); code != 0 || !strings.Contains(out, "latest release") || string(got) != "old" {
		t.Fatalf("exit %d: %s", code, out)
	}
	if _, _, code := run(t, "update", "--version", "latest"); code == 0 {
		t.Error("bad version accepted")
	}
}

func TestChecksumOf(t *testing.T) {
	sums := []byte(strings.Repeat("a", 64) + "  zero7ctl-linux-amd64\n" + strings.Repeat("b", 64) + " *zero7ctl-windows-amd64.exe\n")
	if got, err := checksumOf(sums, "zero7ctl-windows-amd64.exe"); err != nil || got != strings.Repeat("b", 64) {
		t.Errorf("windows: %q %v", got, err)
	}
	if _, err := checksumOf(sums, "zero7ctl-darwin-arm64"); err == nil {
		t.Error("missing file found")
	}
	if assetName("windows", "arm64") != "zero7ctl-windows-arm64.exe" || assetName("darwin", "arm64") != "zero7ctl-darwin-arm64" {
		t.Error("asset names")
	}
}

func TestUpdateRefusesTheFilesOfAnotherRelease(t *testing.T) {
	exe := fakeReleasesOf(t, "new program", sum("new program"), "v1.0.0 "+testCommit+"\n")
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	if _, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign"); code == 0 || !strings.Contains(errOut, "not v9.9.9") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("program replaced: %q", got)
	}
}

func TestUpdateRunsTheNewProgramOnTheSameStack(t *testing.T) {
	home := fakeRelease(t)
	exe := fakeReleases(t, "new program", sum("new program"))
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	calls := fakeStream(t)
	if _, errOut, code := run(t, "update", "--cosign", "/usr/bin/cosign"); code != 0 {
		t.Fatal(errOut)
	}
	if len(*calls) != 1 || (*calls)[0].Name != exe || strings.Join((*calls)[0].Args, " ") != "--root "+home+" compose up --docker docker --cosign /usr/bin/cosign" {
		t.Fatalf("stack update %v", *calls)
	}
}

func TestUpdateNeverGoesBackOnItsOwn(t *testing.T) {
	exe := fakeReleases(t, "new program", sum("new program"))
	old := Version
	t.Cleanup(func() { Version = old })
	Version = "v10.0.0"
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	if _, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign"); code == 0 || !strings.Contains(errOut, "older") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("program replaced: %q", got)
	}
	if _, errOut, code := run(t, "update", "--no-stack", "--version", "v9.9.9", "--cosign", "/usr/bin/cosign"); code != 0 {
		t.Fatalf("explicit downgrade: %s", errOut)
	}
	if !olderVersion("v1.9.0", "v1.10.0") || olderVersion("v2.0.0", "v1.10.0") || olderVersion("v1.0.0", "v1.0.0") {
		t.Error("olderVersion")
	}
}

func TestUpdateExplainsAProgramItCannotReplace(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs a folder without write permission")
	}
	exe := fakeReleases(t, "new program", sum("new program"))
	dir := filepath.Dir(exe)
	if err := os.Chmod(dir, 0o500); err != nil { //nolint:gosec // G302: test folder
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) //nolint:gosec // G302: test folder
	rec := &recorder{}
	runner = func(io.Writer) deploy.Runner { return rec }
	_, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign")
	if code == 0 || !strings.Contains(errOut, "install v9.9.9 with the install command of the README") ||
		!strings.Contains(errOut, "/download/v9.9.9/"+assetName(runtime.GOOS, runtime.GOARCH)) || strings.Contains(errOut, "compose up") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	if len(rec.calls) != 0 {
		t.Errorf("downloaded and checked before the write check: %v", rec.calls)
	}
	if got, _ := os.ReadFile(exe); string(got) != "old" {
		t.Fatalf("program replaced: %q", got)
	}
}

// In a folder of root (read-only here) the verified program goes in with sudo.
func TestUpdateInstallsWithSudoIntoAReadOnlyFolder(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs a folder the test cannot write")
	}
	exe := fakeReleases(t, "new program", sum("new program"))
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	oldSudo, oldInstall, oldTerm := findSudo, sudoInstall, isTerminal
	t.Cleanup(func() { findSudo, sudoInstall, isTerminal = oldSudo, oldInstall, oldTerm })
	findSudo = func() string { return "/usr/bin/sudo" }
	isTerminal = func(io.Reader) bool { return true }
	var installed string
	sudoInstall = func(_ context.Context, src, dst string) error {
		b, err := os.ReadFile(src)
		installed = string(b)
		if dst != exe {
			t.Errorf("install to %s", dst)
		}
		return err
	}
	dir := filepath.Dir(exe)
	if err := os.Chmod(dir, 0o500); err != nil { //nolint:gosec // G302: a read-only folder for the test
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) //nolint:gosec // G302: the test folder again writable
	out, errOut, code := run(t, "update", "--no-stack", "--cosign", "/usr/bin/cosign")
	if code != 0 || installed != "new program" || !strings.Contains(out, "installing with sudo") {
		t.Fatalf("exit %d, installed %q: %s %s", code, installed, out, errOut)
	}
	// Without a terminal (sudo cannot ask): the hint as before.
	isTerminal = func(io.Reader) bool { return false }
	installed = ""
	if _, errOut, code := run(t, "update", "--no-stack", "--force", "--cosign", "/usr/bin/cosign"); code == 0 || installed != "" ||
		!strings.Contains(errOut, "install command of the README") {
		t.Errorf("no terminal: exit %d %s", code, errOut)
	}
}
