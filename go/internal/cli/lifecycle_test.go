package cli

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/kube"
	"github.com/benascode/zero-7/go/internal/stock"
)

// TestMain keeps the remembered stack location of every test out of the user's config dir.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "zero7ctl-config-")
	if err != nil {
		panic(err)
	}
	locationFile = func() (string, error) { return filepath.Join(dir, "zero7ctl", "stack"), nil }
	// No test reaches a real cluster or the user's logins.
	kube.ConfigFile = func(target string) string { return filepath.Join(dir, "zero7ctl", target+".kubeconfig") }
	connect = oldConnect
	deploy.Kustomize = fakeKustomize
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// oldConnect is the connect of the tests: no cluster unless a test fakes one.
func oldConnect(string, string) (cluster, error) { return nil, errors.New("no cluster in tests") }

// fakeKustomize renders a namespace and a deployment (the overlays of fakeRepo are empty).
func fakeKustomize(string) ([]byte, error) {
	return []byte("kind: Namespace\nmetadata: {name: zero7, labels: {app.kubernetes.io/part-of: zero7}}\n---\n" +
		"kind: Deployment\nmetadata: {name: a, labels: {app.kubernetes.io/part-of: zero7}}\n"), nil
}

// releaseWithoutHome is a release build that finds its stack like on a user's computer:
// no ZERO7_HOME, a fresh config dir and HOME.
func releaseWithoutHome(t *testing.T) (cwd, home string) {
	t.Helper()
	fakeRelease(t)
	t.Setenv(homeEnv, "")
	home = t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	cfg := filepath.Join(t.TempDir(), "stack")
	old := locationFile
	locationFile = func() (string, error) { return cfg, nil }
	t.Cleanup(func() { locationFile = old })
	cwd = t.TempDir()
	t.Chdir(cwd)
	return cwd, home
}

func TestInitPutsTheStackIntoTheCurrentFolderAndRemembersIt(t *testing.T) {
	cwd, _ := releaseWithoutHome(t)
	if _, errOut, code := run(t, "compose", "status"); code == 0 || !strings.Contains(errOut, "no stack set up yet") {
		t.Fatalf("before init: %d %s", code, errOut)
	}
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	want := filepath.Join(cwd, stackDirName)
	if _, err := os.Stat(filepath.Join(want, "docker-compose", ".env")); err != nil {
		t.Fatal(err)
	}
	if got := rememberedStack(); got != want {
		t.Fatalf("remembered %q, want %q", got, want)
	}
	// From any other folder the same stack.
	t.Chdir(t.TempDir())
	if got, err := stackRoot(&options{}); err != nil || got != want {
		t.Fatalf("stack root %q %v", got, err)
	}
}

func TestOldStacksInTheHomeFolderAreStillFound(t *testing.T) {
	_, home := releaseWithoutHome(t)
	old := filepath.Join(home, stackDirName, "docker-compose")
	if err := os.MkdirAll(old, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, ".env"), []byte("SHOP_HOST=www.localhost\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := stackRoot(&options{}); err != nil || got != filepath.Join(home, stackDirName) {
		t.Fatalf("stack root %q %v", got, err)
	}
}

func TestMoveTakesTheStackToANewFolder(t *testing.T) {
	cwd, _ := releaseWithoutHome(t)
	calls := fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	from := filepath.Join(cwd, stackDirName)
	to := filepath.Join(t.TempDir(), "projects", "zero7")
	if _, errOut, code := run(t, "compose", "move", from+"/inside"); code == 0 || !strings.Contains(errOut, "inside the stack") {
		t.Fatalf("inside: %d %s", code, errOut)
	}
	out, errOut, code := run(t, "compose", "move", to)
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	if _, err := os.Stat(from); !os.IsNotExist(err) {
		t.Errorf("old folder left: %v", err)
	}
	if err := deploy.CheckEnvFile(filepath.Join(to, "docker-compose", ".env")); err != nil {
		t.Fatal(err)
	}
	if rememberedStack() != to {
		t.Errorf("remembered %q", rememberedStack())
	}
	if len(*calls) == 0 || !strings.Contains((*calls)[0].String(), "down") {
		t.Errorf("stack not stopped first: %v", *calls)
	}
	if !strings.Contains(out, "done: compose @ "+testCommit) {
		t.Errorf("not started again:\n%s", out)
	}
	if _, errOut, code := run(t, "compose", "move", to); code == 0 || !strings.Contains(errOut, "already in") {
		t.Errorf("same folder: %d %s", code, errOut)
	}
}

func TestTeardownRemovesEverythingAfterConfirmation(t *testing.T) {
	cwd, _ := releaseWithoutHome(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	rec := &recorder{}
	oldRunner := runner
	runner = func(io.Writer) deploy.Runner { return rec }
	t.Cleanup(func() { runner = oldRunner })
	root := filepath.Join(cwd, stackDirName)
	var out bytes.Buffer
	o := &options{docker: "docker"}
	if err := runTeardown(context.Background(), o, bufio.NewReader(strings.NewReader("no\n")), true, &out, &out); err == nil {
		t.Fatal("deleted without typing delete")
	}
	if _, err := os.Stat(root); err != nil {
		t.Fatal("folder gone without confirmation")
	}
	if err := runTeardown(context.Background(), o, bufio.NewReader(strings.NewReader("delete\n")), true, &out, &out); err != nil {
		t.Fatalf("%v\n%s", err, out.String())
	}
	if _, err := os.Stat(root); !os.IsNotExist(err) {
		t.Errorf("folder left: %v", err)
	}
	if rememberedStack() != "" {
		t.Errorf("location still remembered: %q", rememberedStack())
	}
	// The stack of its settings file (quiet: compose output only on failure), then by project name.
	var downs []string
	for _, c := range rec.calls {
		if strings.Contains(c.String(), "down --volumes") {
			downs = append(downs, c.String())
			if !c.Quiet {
				t.Errorf("not quiet: %s", c)
			}
		}
	}
	if len(downs) != 3 || !strings.Contains(downs[0], "--env-file") {
		t.Errorf("data not removed: %q", downs)
	}
}

// legacyRunner has volumes of the old project zero7-prod and records the commands.
type legacyRunner struct {
	recorder
	copied bool
}

func (r *legacyRunner) Run(ctx context.Context, c deploy.Cmd) ([]byte, error) {
	args := strings.Join(c.Args, " ")
	switch {
	case strings.HasPrefix(args, "volume ls") && strings.Contains(args, "project="+deploy.LegacyComposeProject):
		r.calls = append(r.calls, c)
		return []byte("zero7-prod_pgdata\nzero7-prod_caddy-data\n"), nil
	case strings.HasPrefix(args, "volume ls"):
		r.calls = append(r.calls, c)
		if r.copied {
			return []byte("zero7_pgdata\n"), nil
		}
		return nil, nil
	case strings.HasPrefix(args, "volume inspect"):
		if !r.copied {
			return nil, errors.New("no such volume")
		}
	case strings.HasPrefix(args, "run --rm --network none"):
		r.copied = true
	}
	return r.recorder.Run(ctx, c)
}

func TestUpMovesTheDataOfTheOldProjectName(t *testing.T) {
	home := fakeRelease(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	rec := &legacyRunner{}
	s := deploy.ComposeStack{Run: rec, Docker: "docker", Dir: filepath.Join(home, "docker-compose")}
	var log bytes.Buffer
	old, err := migrateLegacyProject(context.Background(), s, "docker", &log)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(old, " ") != "zero7-prod_pgdata zero7-prod_caddy-data" {
		t.Fatalf("old volumes %v", old)
	}
	var created, copied []string
	for _, c := range rec.calls {
		a := strings.Join(c.Args, " ")
		if strings.HasPrefix(a, "volume create") {
			created = append(created, c.Args[len(c.Args)-1])
			if !strings.Contains(a, "com.docker.compose.project=zero7 ") {
				t.Errorf("volume without the project label: %s", a)
			}
		}
		if strings.HasPrefix(a, "run --rm --network none") {
			copied = append(copied, a)
			if !strings.Contains(a, "zero7-prod_pgdata:/from:ro") && !strings.Contains(a, "zero7-prod_caddy-data:/from:ro") {
				t.Errorf("copy %s", a)
			}
		}
	}
	if strings.Join(created, " ") != "zero7_pgdata zero7_caddy-data" || len(copied) != 2 {
		t.Errorf("created %v, copied %v", created, copied)
	}
	// Both old and new volumes: nothing is copied over existing data.
	if _, err := migrateLegacyProject(context.Background(), s, "docker", &log); err == nil {
		t.Error("copied over the new volumes")
	}
}

func TestStaffUsersNeedAKnownRoleAndAStrongPassword(t *testing.T) {
	ok := stock.Staff{FirstName: "Anna", LastName: "Muster", Email: "anna@example.ch", Role: "verkauf", Password: strings.Repeat("x", 12)}
	if err := ok.Check(); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []stock.Staff{
		{FirstName: "Anna", LastName: "Muster", Email: "anna@example.ch", Role: "chef", Password: ok.Password},
		{FirstName: "Anna", LastName: "Muster", Email: "anna", Role: "lager", Password: ok.Password},
		{FirstName: "", LastName: "Muster", Email: "anna@example.ch", Role: "lager", Password: ok.Password},
		{FirstName: "Anna", LastName: "Muster", Email: "anna@example.ch", Role: "lager", Password: "short"},
	} {
		if bad.Check() == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}
