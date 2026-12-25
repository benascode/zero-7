package cli

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/bundle"
	"github.com/benascode/zero-7/go/internal/deploy"
)

const testCommit = "0123456789abcdef0123456789abcdef01234567"

// fakeRelease makes this a release build with the stack in a temporary ZERO7_HOME; the
// bundle is the repository's own files.
func fakeRelease(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv(homeEnv, home)
	oldAvail, oldInstall, oldCommit, oldVersion := bundleAvailable, installBundle, Commit, Version
	t.Cleanup(func() { bundleAvailable, installBundle, Commit, Version = oldAvail, oldInstall, oldCommit, oldVersion })
	bundleAvailable = func() bool { return true }
	repo, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	installBundle = func(root string) error {
		for _, p := range bundle.Paths {
			data, err := os.ReadFile(filepath.Join(repo, p))
			if err != nil {
				return err
			}
			dst := filepath.Join(root, p)
			if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
				return err
			}
			if err := os.WriteFile(dst, data, 0o600); err != nil { //nolint:gosec // G703: test paths
				return err
			}
		}
		return nil
	}
	Commit, Version = testCommit, "v1.0.0"
	// docker volume ls finds no other stack.
	oldRunner := runner
	t.Cleanup(func() { runner = oldRunner })
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	return home
}

func fakeStream(t *testing.T) *[]deploy.Cmd {
	t.Helper()
	var calls []deploy.Cmd
	old := stream
	stream = func(_ context.Context, c deploy.Cmd, _, _ io.Writer) error {
		calls = append(calls, c)
		return nil
	}
	t.Cleanup(func() { stream = old })
	return &calls
}

func TestInitWritesSettingsOnce(t *testing.T) {
	home := fakeRelease(t)
	out, errOut, code := run(t, "compose", "init", "-y", "--name", "Kinder & Co")
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	path := filepath.Join(home, "docker-compose", ".env")
	if err := deploy.CheckEnvFile(path); err != nil {
		t.Fatal(err)
	}
	env, err := deploy.ReadEnv(path)
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"ZERO7_TAG": testCommit, "SHOP_HOST": "www.localhost", "API_HOST": "api.localhost",
		"POS_HOST": "kasse.localhost", "STORE_LEGAL_NAME": "Kinder & Co", "STORE_EMAIL": "shop@example.com",
		"EMAIL_DISABLED": "false", "SMTP_HOST": "mailpit", "SMTP_TLS_CA_FILE": "/tls/ca.crt", "PAYMENT_DEMO": "true"} {
		if env[k] != want {
			t.Errorf("%s = %q, want %q", k, env[k], want)
		}
	}
	seen := map[string]bool{}
	for _, k := range deploy.GeneratedSecrets {
		if len(env[k]) < 60 || seen[env[k]] {
			t.Errorf("%s not a new random secret", k)
		}
		seen[env[k]] = true
		if strings.Contains(out+errOut, env[k]) {
			t.Errorf("%s printed", k)
		}
	}
	for _, p := range bundle.Paths {
		if _, err := os.Stat(filepath.Join(home, p)); err != nil {
			t.Errorf("stack file missing: %v", err)
		}
	}
	before, _ := os.ReadFile(path)
	out, _, code = run(t, "compose", "init", "-y")
	after, _ := os.ReadFile(path)
	if code != 0 || !strings.Contains(out, "settings kept") || !bytes.Equal(before, after) {
		t.Fatalf("second init: exit %d, %s", code, out)
	}
}

func TestInitAsksOnATerminal(t *testing.T) {
	home := fakeRelease(t)
	in := bufio.NewReader(strings.NewReader("Mein Laden\nladen@shop.example.ch\nShop.Example.ch\n"))
	var out, errOut bytes.Buffer
	if code := execute(context.Background(), in, true, &out, &errOut, []string{"compose", "init"}); code != 0 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	env, err := deploy.ReadEnv(filepath.Join(home, "docker-compose", ".env"))
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"SHOP_HOST": "www.shop.example.ch", "ACME_EMAIL": "laden@shop.example.ch",
		"STORE_LEGAL_NAME": "Mein Laden", "PAYMENT_DEMO": "false"} {
		if env[k] != want {
			t.Errorf("%s = %q, want %q", k, env[k], want)
		}
	}
	if !strings.Contains(out.String(), "Store name [Demo Store]: ") || !strings.Contains(out.String(), "point the DNS names") {
		t.Errorf("output %s", out.String())
	}
}

func TestInitRejects(t *testing.T) {
	for _, args := range [][]string{{"--domain", "bad_domain"}, {"--domain", "shop.example.ch"}, {"--email", "nobody"}, {"--name", " "}} {
		home := fakeRelease(t)
		if _, _, code := run(t, append([]string{"compose", "init", "-y"}, args...)...); code == 0 {
			t.Errorf("%v accepted", args)
		}
		if _, err := os.Stat(filepath.Join(home, "docker-compose", ".env")); err == nil {
			t.Errorf("%v: settings written", args)
		}
	}
}

func TestUpDeploysTheReleaseOfThisBuild(t *testing.T) {
	home := fakeRelease(t)
	if _, errOut, code := run(t, "compose", "up"); code == 0 || !strings.Contains(errOut, "compose init first") {
		t.Fatalf("up without init: %d %s", code, errOut)
	}
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	path := filepath.Join(home, "docker-compose", ".env")
	if err := deploy.SetEnvValue(path, "ZERO7_TAG", "old"); err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	old := runner
	runner = func(io.Writer) deploy.Runner { return rec }
	t.Cleanup(func() { runner = old })

	out, errOut, code := run(t, "compose", "up")
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	verified, up := 0, false
	for _, c := range rec.calls {
		args := strings.Join(c.Args, " ")
		if slices.Contains(c.Args, "verify") && strings.Contains(args, ":"+testCommit) {
			verified++
		}
		if strings.Contains(args, "compose --project-name zero7 --project-directory "+filepath.Join(home, "docker-compose")) &&
			slices.Contains(c.Args, "up") && slices.Contains(c.Env, "ZERO7_TAG="+testCommit) {
			up = true
		}
	}
	if verified != len(deploy.Images) || !up {
		t.Errorf("verified %d, up %v: %v", verified, up, rec.calls)
	}
	if env, _ := deploy.ReadEnv(path); env["ZERO7_TAG"] != testCommit {
		t.Errorf("ZERO7_TAG = %q", env["ZERO7_TAG"])
	}
	if !strings.Contains(out, "https://www.localhost") || !strings.Contains(out, "https://api.localhost/dashboard/") {
		t.Errorf("no URLs: %s", out)
	}
	// Quiet: a summary of the signatures, no compose command line; the hint to seed the new database.
	if strings.Contains(out, "signature ok:") || strings.Contains(out, "--project-name") ||
		!strings.Contains(out, "signatures ok: ") || !strings.Contains(out, "zero7ctl compose seed") {
		t.Errorf("output:\n%s", out)
	}
	if out, _, _ := run(t, "compose", "up", "--verbose"); !strings.Contains(out, "signature ok:") || !strings.Contains(out, "--project-name") {
		t.Errorf("verbose output:\n%s", out)
	}
}

func TestStackCommandsRunCompose(t *testing.T) {
	home := fakeRelease(t)
	calls := fakeStream(t)
	if _, errOut, code := run(t, "compose", "status"); code == 0 || !strings.Contains(errOut, "compose init first") {
		t.Fatalf("status without init: %d %s", code, errOut)
	}
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	for _, args := range [][]string{{"status"}, {"logs", "-f", "api"}, {"down"}} {
		if _, errOut, code := run(t, append([]string{"compose"}, args...)...); code != 0 {
			t.Fatalf("%v: %s", args, errOut)
		}
	}
	want := []string{"ps --all", "logs --tail 100 --follow api", "down"}
	if len(*calls) != len(want) {
		t.Fatalf("calls %v", *calls)
	}
	for i, c := range *calls {
		args := strings.Join(c.Args, " ")
		if !strings.Contains(args, "--env-file "+filepath.Join(home, "docker-compose", ".env")) || !strings.Contains(args, want[i]) {
			t.Errorf("call %d: %s", i, args)
		}
	}
}

func TestPasswordIsNeverPrinted(t *testing.T) {
	home := fakeRelease(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	env, _ := deploy.ReadEnv(filepath.Join(home, "docker-compose", ".env"))
	var copied []byte
	old := copyToClipboard
	t.Cleanup(func() { copyToClipboard = old })
	copyToClipboard = func(_ context.Context, data []byte) error { copied = data; return nil }
	out, errOut, code := run(t, "compose", "password")
	if code != 0 || strings.Contains(out+errOut, env["SUPERADMIN_PASSWORD"]) || string(copied) != env["SUPERADMIN_PASSWORD"] {
		t.Fatalf("exit %d, password printed or not copied", code)
	}
	copyToClipboard = func(context.Context, []byte) error { return errors.New("no clipboard tool found") }
	out, errOut, code = run(t, "compose", "password")
	if code == 0 || strings.Contains(out+errOut, env["SUPERADMIN_PASSWORD"]) || !strings.Contains(errOut, "SUPERADMIN_PASSWORD in") {
		t.Fatalf("no clipboard: exit %d, password printed or no hint", code)
	}
}

// volumeRunner answers docker volume ls with an existing stack until compose down --volumes
// ran (or always, with keep), and records the rest.
type volumeRunner struct {
	recorder
	deleted, keep bool
}

func (r *volumeRunner) Run(ctx context.Context, c deploy.Cmd) ([]byte, error) {
	if len(c.Args) > 1 && c.Args[0] == "volume" {
		r.calls = append(r.calls, c)
		if r.deleted && !r.keep {
			return nil, nil
		}
		return []byte("zero7-prod_pgdata\n"), nil
	}
	if slices.Contains(c.Args, "--volumes") {
		r.deleted = true
	}
	return r.recorder.Run(ctx, c)
}

func TestInitProtectsTheDataOfAnotherStack(t *testing.T) {
	home := fakeRelease(t)
	rec := &volumeRunner{}
	runner = func(io.Writer) deploy.Runner { return rec }
	path := filepath.Join(home, "docker-compose", ".env")
	if _, errOut, code := run(t, "compose", "init", "-y"); code == 0 || !strings.Contains(errOut, "--adopt") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	if _, err := os.Stat(path); err == nil {
		t.Fatal("settings written next to another stack's data")
	}

	old := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(old, []byte("SHOP_HOST=www.localhost\nAPI_HOST=api.localhost\nPOS_HOST=kasse.localhost\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, errOut, code := run(t, "compose", "init", "--adopt", old); code != 0 {
		t.Fatal(errOut)
	}
	if got, _ := os.ReadFile(path); !strings.HasPrefix(string(got), "SHOP_HOST=www.localhost") {
		t.Fatalf("adopted %q", got)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	// Nothing is deleted while the input is wrong, and the data must really be gone.
	if _, _, code := run(t, "compose", "init", "-y", "--delete-old-data", "--domain", "shop.example.ch"); code == 0 || rec.deleted {
		t.Fatalf("exit %d, deleted %v", code, rec.deleted)
	}
	rec.keep = true
	if _, errOut, code := run(t, "compose", "init", "-y", "--delete-old-data"); code == 0 || !strings.Contains(errOut, "still there") {
		t.Fatalf("volume left: exit %d %s", code, errOut)
	}
	if _, err := os.Stat(path); err == nil {
		t.Fatal("settings written while old data is left")
	}
	rec.keep, rec.deleted = false, false
	if _, errOut, code := run(t, "compose", "init", "-y", "--delete-old-data"); code != 0 {
		t.Fatal(errOut)
	}
	down := false
	for _, c := range rec.calls {
		down = down || strings.Join(c.Args, " ") == "compose --project-name zero7 down --volumes --remove-orphans"
	}
	if !down {
		t.Errorf("old stack not removed: %v", rec.calls)
	}
}

func TestDevelopmentBuildUsesTheRepository(t *testing.T) {
	old := bundleAvailable
	t.Cleanup(func() { bundleAvailable = old })
	bundleAvailable = func() bool { return false }
	root := fakeRepo(t)
	wd, _ := os.Getwd()
	t.Cleanup(func() { _ = os.Chdir(wd) })
	if err := os.Chdir(filepath.Join(root, "kubernetes")); err != nil {
		t.Fatal(err)
	}
	got, err := stackRoot(&options{})
	if err != nil {
		t.Fatal(err)
	}
	if want, _ := filepath.EvalSymlinks(root); got != want && got != root {
		t.Errorf("stack root %s, want %s", got, root)
	}
	if _, errOut, code := run(t, "compose", "up"); code == 0 || !strings.Contains(errOut, "compose init first") {
		t.Errorf("up: %d %s", code, errOut)
	}
}

// psRunner answers docker ps with the working directory of running containers.
type psRunner struct {
	recorder
	dir string
}

func (r *psRunner) Run(ctx context.Context, c deploy.Cmd) ([]byte, error) {
	if len(c.Args) > 0 && c.Args[0] == "ps" && slices.Contains(c.Args, "--all") {
		return []byte(r.dir + "\n"), nil
	}
	return r.recorder.Run(ctx, c)
}

func TestUpRefusesTheStackOfAnotherDirectory(t *testing.T) {
	fakeRelease(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	runner = func(io.Writer) deploy.Runner { return &psRunner{dir: "/elsewhere/docker-compose"} }
	if _, errOut, code := run(t, "compose", "up"); code == 0 || !strings.Contains(errOut, "belongs to /elsewhere/docker-compose") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
}

func TestRepositoryCheckoutKeepsItsFiles(t *testing.T) {
	home := fakeRelease(t)
	if err := os.MkdirAll(filepath.Join(home, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	installed := false
	installBundle = func(string) error { installed = true; return nil }
	if err := installStackFiles(home); err != nil || installed {
		t.Fatalf("installed into a checkout: %v", err)
	}
}
