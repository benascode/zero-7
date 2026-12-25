package cli

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
)

// clusterRunner answers like an APPUiO cluster without CloudNativePG and records the commands.
type clusterRunner struct {
	recorder
	nsCreated, deployed bool
}

func (r *clusterRunner) Run(ctx context.Context, c deploy.Cmd) ([]byte, error) {
	a := strings.Join(c.Args, " ")
	switch {
	case a == "whoami":
		return []byte("someone\n"), nil
	case a == "whoami --show-server":
		return []byte("https://api.example.appuio.cloud:6443\n"), nil
	case strings.HasPrefix(a, "get ingresses.config.openshift.io"):
		return []byte("apps.example.appuio.cloud"), nil
	case strings.HasPrefix(a, "get crd"):
		r.calls = append(r.calls, c)
		return []byte("Error from server (NotFound)"), errNotFound
	case strings.HasPrefix(a, "get namespace"):
		r.calls = append(r.calls, c)
		if !r.nsCreated {
			if strings.Contains(a, "--ignore-not-found") {
				return nil, nil
			}
			return nil, errNotFound
		}
		return []byte("namespace/zero7\n"), nil
	case strings.HasPrefix(a, "get deployment zero7-api"):
		if !r.deployed {
			return nil, nil
		}
		return []byte("deployment.apps/zero7-api\n"), nil
	case strings.HasPrefix(a, "get route"):
		return []byte("zero7-api.apps.example.appuio.cloud=True\n"), nil
	case strings.HasPrefix(a, "create namespace"):
		r.nsCreated = true
	case strings.HasPrefix(a, "auth can-i"):
		return []byte("yes\n"), nil
	case strings.HasPrefix(a, "delete namespace"):
		r.nsCreated, r.deployed = false, false
	}
	return r.recorder.Run(ctx, c)
}

var errNotFound = os.ErrNotExist

func TestOpenShiftSetupWritesTheOverlayAndCreatesTheNamespace(t *testing.T) {
	fakeRelease(t)
	bundleAvailable = func() bool { return false } // the manifests of this checkout
	rec := &clusterRunner{}
	runner = func(io.Writer) deploy.Runner { return rec }
	var seeded bool
	oldPop := populateIn
	t.Cleanup(func() { populateIn = oldPop })
	populateIn = func(context.Context, deploy.Runner, string, string) error { seeded = true; return nil }
	dir := filepath.Join(t.TempDir(), "zero7-openshift")
	out, errOut, code := run(t, "openshift", "setup", "-y", "--dir", dir, "--email", "shop@example.ch",
		"--name", "Kinder & Co", "--sample=false", "--cosign", "cosign")
	if code != 0 {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	overlay := filepath.Join(dir, overlayDir)
	k, err := os.ReadFile(filepath.Join(overlay, "kustomization.yml"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"components/postgres-statefulset", "components/appuio", "components/small-quota",
		"zero7-db-admin", `value: "zero7-www.apps.example.appuio.cloud"`, `value: "https://zero7-api.apps.example.appuio.cloud"`,
		`value: "Kinder \u0026 Co"`, "/data/PAYMENT_DEMO, value: 'true'"} {
		if !strings.Contains(string(k), want) {
			t.Errorf("overlay lacks %q:\n%s", want, k)
		}
	}
	if strings.Contains(string(k), "openshift-operators") {
		t.Error("CloudNativePG patch without CloudNativePG")
	}
	for _, f := range []string{"secrets.env", "pos.env", "s3.env", "db-admin.env"} {
		if err := deploy.CheckEnvFile(filepath.Join(overlay, f)); err != nil {
			t.Error(err)
		}
	}
	secrets, _ := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
	if strings.Contains(out+errOut, secrets["SUPERADMIN_PASSWORD"]) || !strings.HasPrefix(secrets["NATS_PASSWORD"], "n") {
		t.Error("secret printed or NATS password without a letter first")
	}
	if !rec.nsCreated || !seeded || !strings.Contains(out, "done: openshift @ "+testCommit) {
		t.Errorf("namespace %v, seeded %v:\n%s", rec.nsCreated, seeded, out)
	}
	for _, c := range rec.calls {
		if strings.HasPrefix(strings.Join(c.Args, " "), "get namespace") && c.Name != "oc" {
			t.Errorf("cluster command with %q, want oc", c.Name)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, ".gitignore")); err != nil {
		t.Error("no .gitignore for the secrets")
	}
	rec.deployed = true
	// Another folder must not hand new secrets to the running installation.
	if _, errOut, code := run(t, "openshift", "setup", "-y", "--dir", filepath.Join(t.TempDir(), "other"),
		"--email", "shop@example.ch", "--sample=false", "--cosign", "cosign"); code == 0 || !strings.Contains(errOut, "lacks secrets.env") {
		t.Errorf("setup from another folder: %d %s", code, errOut)
	}
	// A second run keeps the secrets.
	if _, errOut, code := run(t, "openshift", "setup", "-y", "--dir", dir, "--sample=false", "--cosign", "cosign"); code != 0 {
		t.Fatal(errOut)
	}
	again, _ := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
	if again["SUPERADMIN_PASSWORD"] != secrets["SUPERADMIN_PASSWORD"] {
		t.Error("secrets replaced on the second run")
	}

	other := t.TempDir()
	if _, errOut, code := run(t, "openshift", "teardown", "-y", "--dir", other); code != 0 {
		t.Fatal(errOut)
	}
	if _, err := os.Stat(other); err != nil {
		t.Error("teardown removed a folder that is not a working folder")
	}
	if _, errOut, code := run(t, "openshift", "teardown", "-y", "--dir", dir); code != 0 {
		t.Fatal(errOut)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Errorf("working folder left: %v", err)
	}
}
