package cli

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/kube"
)

// fakeOpenShift answers like an APPUiO cluster without CloudNativePG: cluster objects and
// namespaces before their creation are forbidden (not found for the client).
type fakeOpenShift struct {
	deploy.DryCluster
	nsCreated, deployed, seeded bool
	applied                     int
}

func (f *fakeOpenShift) Host() string                           { return "https://api.example.appuio.cloud:6443" }
func (f *fakeOpenShift) WhoAmI(context.Context) (string, error) { return "someone", nil }
func (f *fakeOpenShift) CreateNamespace(context.Context, string) error {
	f.nsCreated = true
	return nil
}
func (f *fakeOpenShift) DeleteNamespace(context.Context, string) error {
	f.nsCreated, f.deployed = false, false
	return nil
}
func (f *fakeOpenShift) NamespaceGone(context.Context, string) (bool, error) {
	return !f.nsCreated, nil
}
func (f *fakeOpenShift) CanI(context.Context, string, string, string, string) (bool, error) {
	return f.nsCreated, nil
}
func (f *fakeOpenShift) Apply(context.Context, []byte) error { f.applied++; return nil }
func (f *fakeOpenShift) Exec(_ context.Context, _, deployment string, _ []string) ([]byte, error) {
	f.seeded = deployment == "zero7-api"
	return nil, nil
}

func (f *fakeOpenShift) Get(_ context.Context, gvr schema.GroupVersionResource, _, _ string) (*unstructured.Unstructured, bool, error) {
	switch gvr {
	case gvrNamespace:
		return nil, f.nsCreated, nil
	case gvrDeployment:
		return nil, f.deployed, nil
	case gvrRoute:
		return &unstructured.Unstructured{Object: map[string]any{"status": map[string]any{"ingress": []any{
			map[string]any{"host": "zero7-api.apps.example.appuio.cloud",
				"conditions": []any{map[string]any{"type": "Admitted", "status": "True"}}}}}}}, true, nil
	}
	return nil, false, nil // CRDs, ingress configuration: forbidden on APPUiO
}

func TestOpenShiftSetupWritesTheOverlayAndCreatesTheNamespace(t *testing.T) {
	fakeRelease(t)
	bundleAvailable = func() bool { return false } // the manifests of this checkout
	runner = func(io.Writer) deploy.Runner { return &recorder{} }
	rec := &fakeOpenShift{}
	connect = func(target, _ string) (cluster, error) {
		if target != "openshift" {
			t.Errorf("connect %s", target)
		}
		return rec, nil
	}
	t.Cleanup(func() { connect = oldConnect })
	// The real overlay of this checkout, rendered by the built-in kustomize.
	deploy.Kustomize = kube.Kustomize
	t.Cleanup(func() { deploy.Kustomize = fakeKustomize })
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
	if !rec.nsCreated || !rec.seeded || rec.applied == 0 || !strings.Contains(out, "done: openshift @ "+testCommit) {
		t.Errorf("namespace %v, seeded %v, applied %d:\n%s", rec.nsCreated, rec.seeded, rec.applied, out)
	}
	if !strings.Contains(out, "CloudNativePG not visible") {
		t.Errorf("no note on the database:\n%s", out)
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

func TestRouteDomainFromTheAPIAddress(t *testing.T) {
	for server, want := range map[string]string{
		"https://api.example.appuio.cloud:6443": "apps.example.appuio.cloud",
		"https://api.okd.example.ch:6443":       "apps.okd.example.ch",
		"https://k8s.example.ch:6443":           "",
		"https://api.local:6443":                "",
	} {
		if got := domainFromServer(server); got != want {
			t.Errorf("domainFromServer(%s) = %q, want %q", server, got, want)
		}
	}
}

func TestLoginTokenAndServer(t *testing.T) {
	for in, want := range map[string]string{
		"sha256~abc": "sha256~abc",
		"oc login --token=sha256~abc --server=https://api.example.ch:6443": "sha256~abc",
		"two words": "",
	} {
		if got := loginToken(in); got != want {
			t.Errorf("loginToken(%q) = %q, want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{ //nolint:gosec // G101: made-up tokens of the test
		"oc login --token=sha256~abc --server=https://api.example.ch:6443": "https://api.example.ch:6443",
		"oc login --server https://api.example.ch:6443 --token=x":          "https://api.example.ch:6443",
		"oc login https://api.example.ch:6443 --token=x":                   "https://api.example.ch:6443",
		"oc login --server --token=sha256~secret":                          "",
		"oc login --token=sha256~abc https://api.example.ch:6443":          "https://api.example.ch:6443",
		"oc login -u dev https://api.example.ch:6443":                      "https://api.example.ch:6443",
		"sha256~abc": "",
	} {
		if got := loginServer(in); got != want {
			t.Errorf("loginServer(%q) = %q, want %q", in, got, want)
		}
	}
	if _, err := apiServer("--token=sha256~secret"); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("apiServer accepts a flag: %v", err)
	}
	if _, err := apiServer("oc login --token=sha256~secret"); err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("apiServer repeats its input: %v", err)
	}
	for in, want := range map[string]string{
		"api.example.ch:6443":          "https://api.example.ch:6443",
		"https://api.example.ch:6443/": "https://api.example.ch:6443",
		"http://api.example.ch:6443":   "",
		"https://u:p@api.example.ch":   "",
		"https://api.example.ch/x":     "",
	} {
		got, err := apiServer(in)
		if (err != nil) != (want == "") || got != want && want != "" {
			t.Errorf("apiServer(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
}

func TestOpenShiftLoginKeepsTheTokenInItsOwnFile(t *testing.T) {
	old := checkLogin
	t.Cleanup(func() { checkLogin = old })
	checkLogin = func(_ context.Context, server, token string, _ []byte) (string, error) {
		if server != "https://api.example.ch:6443" || token != "sha256~secret" {
			t.Errorf("login %s %s", server, token)
		}
		return "someone", nil
	}
	t.Setenv(openShiftTokenEnv, "oc login --token=sha256~secret --server=https://api.example.ch:6443")
	// The server from the pasted command (no --server).
	out, errOut, code := run(t, "openshift", "login")
	if code != 0 || strings.Contains(out+errOut, "secret") {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	path := kube.ConfigFile("openshift")
	t.Cleanup(func() { _ = os.Remove(path) })
	if fi, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
		t.Fatalf("login file: %v %v", fi, err)
	}
	if b, _ := os.ReadFile(path); !strings.Contains(string(b), "sha256~secret") || !strings.Contains(string(b), "https://api.example.ch:6443") {
		t.Error("login file lacks server or token")
	}
	if _, _, code := run(t, "openshift", "logout"); code != 0 {
		t.Fatal(code)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("logout kept the login")
	}
}

func (f *fakeOpenShift) SyncExternalSecrets(context.Context, string, string, string, map[string]string, time.Duration) error {
	return nil
}
func (f *fakeOpenShift) RestartStatefulSets(context.Context, string, string, string) error {
	return nil
}
func (f *fakeOpenShift) RestartDeployments(context.Context, string, string, string) error { return nil }
func (f *fakeOpenShift) WaitStatefulSets(context.Context, string, string, time.Duration) error {
	return nil
}
