package deploy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/benascode/zero-7/go/internal/pki"
	"go.yaml.in/yaml/v3"
)

type fakeRunner struct {
	calls  []Cmd
	output map[string][]byte // by first argument
	failOn string
}

func (f *fakeRunner) Run(_ context.Context, c Cmd) ([]byte, error) {
	f.calls = append(f.calls, c)
	key := ""
	if len(c.Args) > 0 {
		key = c.Args[0]
	}
	if f.failOn != "" && strings.Contains(c.String(), f.failOn) {
		return nil, errors.New("boom")
	}
	return f.output[key], nil
}

func TestParseTarget(t *testing.T) {
	for _, in := range []string{"aws", "Azure", " gcp ", "openshift", "onprem", "compose"} {
		if _, err := ParseTarget(in); err != nil {
			t.Errorf("ParseTarget(%q): %v", in, err)
		}
	}
	if _, err := ParseTarget("heroku"); err == nil {
		t.Error("ParseTarget(heroku): want error")
	}
	if Compose.IsKubernetes() || !OpenShift.IsKubernetes() {
		t.Error("IsKubernetes")
	}
}

func TestReleaseValidate(t *testing.T) {
	cases := []struct {
		rel Release
		ok  bool
	}{
		{Release{Registry: DefaultRegistry, Tag: "3f2a9c1"}, true},
		{Release{Registry: "registry.example.ch:5000/shop", Tag: "v1.2.3"}, true},
		{Release{Registry: DefaultRegistry, Tag: "latest"}, false},
		{Release{Registry: DefaultRegistry, Tag: ""}, false},
		{Release{Registry: DefaultRegistry, Tag: "a b"}, false},
		{Release{Registry: DefaultRegistry, Tag: "-x"}, false},
		{Release{Registry: "GHCR.io/x", Tag: "v1"}, false},
		{Release{Registry: "ghcr.io/x;rm", Tag: "v1"}, false},
		{Release{Registry: DefaultRegistry, Tag: "v1", Digests: map[string]string{"zero7-api": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}, true},
		{Release{Registry: DefaultRegistry, Tag: "v1", Digests: map[string]string{"zero7-api": "sha256:abc"}}, false},
		{Release{Registry: DefaultRegistry, Tag: "v1", Digests: map[string]string{"other": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}, false},
	}
	for _, c := range cases {
		if err := c.rel.Validate(); (err == nil) != c.ok {
			t.Errorf("%+v: err=%v, want ok=%v", c.rel, err, c.ok)
		}
	}
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestRenderWrapsOverlayAndLeavesRepoUntouched(t *testing.T) {
	const rendered = "kind: Service\nmetadata: {name: a, labels: {app.kubernetes.io/part-of: zero7}}\n"
	k8s := t.TempDir()
	writeFile(t, filepath.Join(k8s, "overlays", "aws", "kustomization.yml"), "resources: []\n")
	var seen string
	run := runnerFunc(func(c Cmd) ([]byte, error) {
		b, err := os.ReadFile(filepath.Join(c.Args[1], "kustomization.yml"))
		seen = string(b)
		return []byte(rendered), err
	})
	out, err := Render(context.Background(), run, k8s, AWS, Release{Registry: DefaultRegistry, Tag: "abc"}, "kubectl")
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != rendered {
		t.Fatalf("out = %q", out)
	}
	for _, want := range []string{"../overlays/aws", "newName: " + DefaultRegistry + "/zero7-api", `newTag: "abc"`} {
		if !strings.Contains(seen, want) {
			t.Errorf("wrapper lacks %q:\n%s", want, seen)
		}
	}
	if _, err := os.Stat(filepath.Join(k8s, "release")); !os.IsNotExist(err) {
		t.Error("Render wrote into the repository")
	}
}

func TestRenderRejectsSymlinksAndCompose(t *testing.T) {
	k8s := t.TempDir()
	writeFile(t, filepath.Join(k8s, "overlays", "onprem", "kustomization.yml"), "resources: []\n")
	if err := os.Symlink("/etc/passwd", filepath.Join(k8s, "overlays", "onprem", "secrets.env")); err != nil {
		t.Skip("symlinks unsupported:", err)
	}
	run := runnerFunc(func(Cmd) ([]byte, error) { return nil, nil })
	if _, err := Render(context.Background(), run, k8s, OnPrem, Release{Registry: DefaultRegistry, Tag: "abc"}, "kubectl"); err == nil {
		t.Error("want symlink error")
	}
	if _, err := Render(context.Background(), run, k8s, Compose, Release{Registry: DefaultRegistry, Tag: "abc"}, "kubectl"); err == nil {
		t.Error("want error for compose")
	}
}

func TestCheckImages(t *testing.T) {
	rel := Release{Registry: DefaultRegistry, Tag: "abc"}
	ok := "containers:\n  - image: " + rel.Image("zero7-api") + "\n    image: postgres:19\n"
	if err := checkImages([]byte(ok), rel); err != nil {
		t.Errorf("ok manifests: %v", err)
	}
	for _, bad := range []string{
		"  image: zero7-api\n",
		"  - image: ghcr.io/benascode/zero-7/zero7-pos-app:latest\n",
		"  image: \"registry.example.ch:5000/zero7-shop:abc\"\n",
		"  image: " + rel.Image("zero7-api") + "@sha256:00\n",
	} {
		if err := checkImages([]byte(bad), rel); err == nil {
			t.Errorf("%q: want error", bad)
		}
	}
}

type runnerFunc func(Cmd) ([]byte, error)

func (f runnerFunc) Run(_ context.Context, c Cmd) ([]byte, error) { return f(c) }

const manifests = `apiVersion: v1
kind: Namespace
metadata: {name: zero7}
---
apiVersion: v1
kind: ConfigMap
metadata: {name: zero7-api, namespace: zero7}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: zero7-migrate
  namespace: zero7
  labels: {app.kubernetes.io/component: migration}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: zero7-db-setup
  namespace: zero7
  labels: {app.kubernetes.io/component: db-setup}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: zero7-api, namespace: zero7}
spec:
  template:
    metadata: {labels: {app: api}}
---
apiVersion: route.openshift.io/v1
kind: Route
metadata: {name: zero7-api, namespace: zero7}
`

func TestSplit(t *testing.T) {
	p, err := Split([]byte(manifests))
	if err != nil {
		t.Fatal(err)
	}
	check := func(name string, b []byte, want, notWant []string) {
		for _, w := range want {
			if !bytes.Contains(b, []byte("kind: "+w)) {
				t.Errorf("%s lacks %s", name, w)
			}
		}
		for _, w := range notWant {
			if bytes.Contains(b, []byte("kind: "+w)) {
				t.Errorf("%s contains %s", name, w)
			}
		}
	}
	check("namespaces", p.Namespaces, []string{"Namespace"}, []string{"Job", "Deployment"})
	check("platform", p.Platform, []string{"ConfigMap", "Job", "Route"}, []string{"Namespace", "Deployment"})
	if !bytes.Contains(p.Platform, []byte("zero7-db-setup")) || bytes.Contains(p.Platform, []byte("zero7-migrate")) {
		t.Error("platform must hold the db-setup job but no migration job")
	}
	check("migrations", p.Migrations, []string{"Job"}, []string{"ConfigMap", "Deployment", "Namespace"})
	if !bytes.Contains(p.Migrations, []byte("zero7-migrate")) {
		t.Error("migrations lack zero7-migrate")
	}
	check("apps", p.Apps, []string{"Deployment"}, []string{"Job", "ConfigMap"})

	if _, err := Split([]byte("kind: ConfigMap\n")); err == nil {
		t.Error("want error without Namespace/Deployment")
	}
	if _, err := Split([]byte("metadata: {}\n")); err == nil {
		t.Error("want error without kind")
	}
}

func TestKubernetesApplyOrder(t *testing.T) {
	p, err := Split([]byte(manifests))
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeRunner{}
	var log bytes.Buffer
	k := Kubernetes{Run: f, Kubectl: "oc", Context: "prod", MigrationTimeout: time.Minute, RolloutTimeout: 2 * time.Minute, Log: &log}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	want := []string{"apply", "get secret zero7-nats-tls", "apply", "delete", "apply", "statefulset zero7-nats", "component=db-setup", "apply", "component=migration", "apply", "rollout"}
	if len(f.calls) != len(want) {
		t.Fatalf("calls = %d, want %d", len(f.calls), len(want))
	}
	for i, c := range f.calls {
		if c.Name != "oc" || c.Args[0] != "--context" || c.Args[1] != "prod" || c.Args[2] != want[i] && c.Args[2] != "-n" {
			t.Errorf("call %d = %s", i, c)
		}
		if !strings.Contains(c.String(), want[i]) {
			t.Errorf("call %d = %s, want %s", i, c, want[i])
		}
	}
	if !bytes.Contains(f.calls[2].Stdin, []byte(`"name":"zero7-nats-tls"`)) {
		t.Error("no NATS TLS secret created on a new cluster")
	}
	if strings.Contains(log.String(), "PRIVATE KEY") {
		t.Error("private key in the log")
	}
	if !bytes.Contains(f.calls[4].Stdin, []byte("kind: ConfigMap")) || !bytes.Contains(f.calls[7].Stdin, []byte("app.kubernetes.io/component: migration")) ||
		!bytes.Contains(f.calls[9].Stdin, []byte("kind: Deployment")) {
		t.Error("phases applied in wrong order")
	}
	if !bytes.Contains(f.calls[9].Stdin, []byte(NATSTLSAnnotation+": ")) {
		t.Error("deployments without the NATS certificate digest")
	}

	f = &fakeRunner{failOn: "--for=condition=complete"}
	k.Run = f
	if err := k.Apply(context.Background(), p); err == nil {
		t.Fatal("want error from failed db setup")
	}
	if len(f.calls) != 7 {
		t.Errorf("migrations applied after failed db setup: %d calls", len(f.calls))
	}
}

func TestCheckEnvFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, ".env")
	if err := CheckEnvFile(path); err == nil {
		t.Error("missing file: want error")
	}
	writeFile(t, path, "A=1\n")
	if err := CheckEnvFile(path); err != nil {
		t.Errorf("0600: %v", err)
	}
	//nolint:gosec // the test needs a group-readable file
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CheckEnvFile(path); err == nil {
		t.Error("0644: want error")
	}
}

func TestComposeDeploy(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".env"), "ZERO7_TAG=old\n")
	writeFile(t, filepath.Join(dir, "nats.conf"), "port: 4222\n")
	// Six api replicas run (autoscaled with --max api=6): the deploy keeps all of them,
	// even above the default limit of 4.
	ps := strings.Repeat("a\tapi\tr/zero7-api:old\n", 6) + "s1\tshop\tr/zero7-shop:old\n"
	f := &fakeRunner{output: map[string][]byte{"ps": []byte(ps)}}
	var log bytes.Buffer
	c := ComposeStack{Run: f, Docker: "docker", Dir: dir, Timeout: 5 * time.Minute, Log: &log}
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 2 || f.calls[0].Args[0] != "ps" {
		t.Fatalf("calls = %v", f.calls)
	}
	up := f.calls[1].String()
	if strings.Contains(up, "shop=") {
		t.Errorf("single replica passed as scale: %s", up)
	}
	for _, w := range []string{"--project-name zero7-prod", "up --detach --pull always --wait --wait-timeout 300", "--force-recreate", "--scale api=6"} {
		if !strings.Contains(up, w) {
			t.Errorf("up lacks %q: %s", w, up)
		}
	}
	if got := strings.Join(f.calls[1].Env, " "); !strings.HasPrefix(got, "ZERO7_REGISTRY="+DefaultRegistry+" ZERO7_TAG=abc ZERO7_API_DIGEST= ") {
		t.Errorf("env = %s", got)
	}
	natsEnv := func() string {
		for _, e := range f.calls[1].Env {
			if v, ok := strings.CutPrefix(e, "ZERO7_NATS_CONFIG="); ok {
				return v
			}
		}
		return ""
	}
	before := natsEnv()
	if before == "" {
		t.Error("no digest of nats.conf in the environment")
	}
	if _, err := os.Stat(filepath.Join(dir, "tls", "server.key")); err != nil {
		t.Errorf("no certificate: %v", err)
	}
	// Second run: certificates still valid, no forced recreate.
	f.calls = nil
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(f.calls[1].String(), "--force-recreate") {
		t.Error("recreated although certificates are valid")
	}
	if natsEnv() != before {
		t.Error("digest of an unchanged nats.conf changed")
	}
	// Changed permissions: a new digest, so compose recreates the NATS container.
	writeFile(t, filepath.Join(dir, "nats.conf"), "port: 4222\nauthorization {}\n")
	f.calls = nil
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if natsEnv() == before {
		t.Error("changed nats.conf keeps its digest")
	}
	// A certificate replaced outside the deploy (compose certs --force) forces a recreate.
	if err := os.Remove(filepath.Join(dir, "tls", "server.crt")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ca.crt", "server.key"} {
		_ = os.Remove(filepath.Join(dir, "tls", name))
	}
	f.calls = nil
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.calls[1].String(), "--force-recreate") {
		t.Error("new certificate without recreate")
	}
	// A failed deploy does not record the certificate: the next one recreates again.
	writeFile(t, filepath.Join(dir, "tls", ".deployed-cert"), "stale\n")
	f.calls = nil
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.calls[1].String(), "--force-recreate") {
		t.Error("certificate differs from the deployed one but no recreate")
	}
	c.Pull = "sometimes"
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err == nil {
		t.Error("invalid pull policy accepted")
	}
}

func TestComposeDryRunWritesNothing(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".env"), "")
	f := &fakeRunner{}
	c := ComposeStack{Run: DryRunner{Real: f}, Docker: "docker", Dir: dir, Timeout: time.Minute, Log: &bytes.Buffer{}, DryRun: true}
	if err := c.Deploy(context.Background(), Release{Registry: DefaultRegistry, Tag: "abc"}); err != nil {
		t.Fatal(err)
	}
	if len(f.calls) != 0 {
		t.Errorf("dry run executed %d commands", len(f.calls))
	}
	if _, err := os.Stat(filepath.Join(dir, "tls")); !os.IsNotExist(err) {
		t.Error("dry run wrote certificates")
	}
}

func TestFindRoot(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "kubernetes"), 0o700); err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(root, "apps", "api")
	if err := os.MkdirAll(sub, 0o700); err != nil {
		t.Fatal(err)
	}
	got, err := FindRoot(sub)
	if err != nil || got != root {
		t.Errorf("FindRoot = %q, %v", got, err)
	}
	if _, err := FindRoot(t.TempDir()); err == nil {
		t.Error("want error outside a repository")
	}
}

func TestKubernetesKeepsAValidNATSCertificate(t *testing.T) {
	p, err := Split([]byte(manifests))
	if err != nil {
		t.Fatal(err)
	}
	// A valid secret from an earlier rollout: read, not replaced, no restart.
	dir := t.TempDir()
	if _, err := pki.EnsureServerTLS(dir, natsHosts, time.Now()); err != nil {
		t.Fatal(err)
	}
	data := map[string][]byte{}
	for key, file := range map[string]string{"ca.crt": pki.CAFile, "tls.crt": pki.CertFile, "tls.key": pki.KeyFile} {
		b, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			t.Fatal(err)
		}
		data[key] = b
	}
	secret, _ := json.Marshal(map[string]any{"data": data})
	f := &fakeRunner{output: map[string][]byte{"-n": secret}}
	var log bytes.Buffer
	k := Kubernetes{Run: f, Kubectl: "kubectl", MigrationTimeout: time.Minute, RolloutTimeout: time.Minute, Log: &log}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	for _, c := range f.calls {
		if bytes.Contains(c.Stdin, []byte("zero7-nats-tls")) {
			t.Errorf("valid certificate replaced: %s", c)
		}
	}
	apps := func(f *fakeRunner) []byte { return f.calls[len(f.calls)-2].Stdin }
	first := apps(f)
	// A retry with the same secret renders the same pod templates (no rollout).
	f = &fakeRunner{output: map[string][]byte{"-n": secret}}
	k.Run = f
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, apps(f)) || !bytes.Contains(first, []byte(NATSTLSAnnotation)) {
		t.Error("same certificate, different pod templates")
	}

	// An expired one is replaced; the new digest rolls NATS and the services out.
	f = &fakeRunner{output: map[string][]byte{"-n": []byte(`{"data":{}}`)}}
	k.Run = f
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(first, apps(f)) {
		t.Error("renewed certificate, pod templates unchanged")
	}
}

func TestAnnotateTLS(t *testing.T) {
	in := []byte("kind: StatefulSet\nmetadata:\n  name: zero7-nats\nspec:\n  template:\n    metadata:\n      labels: {a: b}\n" +
		"---\nkind: StatefulSet\nmetadata:\n  name: zero7-seaweedfs\nspec:\n  template:\n    metadata: {}\n")
	out, err := annotateTLS(in, tlsDigests{nats: "abc"})
	if err != nil {
		t.Fatal(err)
	}
	if n := bytes.Count(out, []byte(NATSTLSAnnotation+`: "abc"`)); n != 1 {
		t.Errorf("annotations = %d, want 1 (NATS only):\n%s", n, out)
	}
	if bytes.Contains(out, []byte(DBTLSAnnotation)) {
		t.Errorf("database annotation without database:\n%s", out)
	}

	in = []byte("kind: StatefulSet\nmetadata:\n  name: zero7-db\nspec:\n  template:\n    metadata: {}\n" +
		"---\nkind: Deployment\nmetadata:\n  name: zero7-api\nspec:\n  template:\n    metadata: {}\n" +
		"---\nkind: StatefulSet\nmetadata:\n  name: zero7-nats\nspec:\n  template:\n    metadata: {}\n")
	if out, err = annotateTLS(in, tlsDigests{nats: "abc", db: "def"}); err != nil {
		t.Fatal(err)
	}
	// The database and its clients (deployments) restart on a new database certificate, NATS does not.
	if n := bytes.Count(out, []byte(DBTLSAnnotation+`: "def"`)); n != 2 {
		t.Errorf("database annotations = %d, want 2:\n%s", n, out)
	}
	if n := bytes.Count(out, []byte(NATSTLSAnnotation+`: "abc"`)); n != 2 {
		t.Errorf("NATS annotations = %d, want 2:\n%s", n, out)
	}
}

// With the postgres-statefulset component zero7ctl creates the database certificate too.
func TestKubernetesApplyCreatesDatabaseCertificate(t *testing.T) {
	db := "---\napiVersion: apps/v1\nkind: StatefulSet\nmetadata:\n  name: zero7-db\n  namespace: zero7\n" +
		"spec:\n  template:\n    metadata: {}\n"
	p, err := Split([]byte(manifests + db))
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeRunner{}
	k := Kubernetes{Run: f, Kubectl: "kubectl", MigrationTimeout: time.Minute, RolloutTimeout: time.Minute, Log: io.Discard}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	created := false
	for _, c := range f.calls {
		if bytes.Contains(c.Stdin, []byte(`"name":"zero7-db-tls"`)) {
			created = true
		}
	}
	if !created {
		t.Error("no database TLS secret created")
	}
	// The database rollout is awaited after the event bus and before the db-setup job.
	var order []string
	for _, c := range f.calls {
		joined := strings.Join(c.Args, " ")
		for _, step := range []string{"statefulset zero7-nats", "statefulset zero7-db ", "complete job -l"} {
			if strings.Contains(joined, step) && !slices.Contains(order, step) {
				order = append(order, step)
			}
		}
	}
	if want := []string{"statefulset zero7-nats", "statefulset zero7-db ", "complete job -l"}; !slices.Equal(order, want) {
		t.Errorf("wait order = %q, want %q", order, want)
	}
	last := f.calls[len(f.calls)-2].Stdin
	if !bytes.Contains(last, []byte(DBTLSAnnotation+": ")) {
		t.Error("deployments without the database certificate digest")
	}
	if ok, err := HasDatabaseStatefulSet([]byte(manifests)); err != nil || ok {
		t.Errorf("HasDatabaseStatefulSet without database = %v, %v", ok, err)
	}
	if ok, err := HasDatabaseStatefulSet([]byte(manifests + db)); err != nil || !ok {
		t.Errorf("HasDatabaseStatefulSet with database = %v, %v", ok, err)
	}
}

// The event bus runs with the same configuration (logins, permissions, TLS) everywhere.
func TestNATSConfigSameForComposeAndKubernetes(t *testing.T) {
	compose, err := os.ReadFile("../../../docker-compose/nats.conf")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../../kubernetes/base/nats/configmap.yml")
	if err != nil {
		t.Fatal(err)
	}
	var cm struct {
		Data map[string]string `yaml:"data"`
	}
	if err := yaml.Unmarshal(raw, &cm); err != nil {
		t.Fatal(err)
	}
	body := func(s string) string {
		lines := strings.Split(strings.TrimSpace(s), "\n")
		for len(lines) > 0 && strings.HasPrefix(lines[0], "#") {
			lines = lines[1:]
		}
		return strings.Join(lines, "\n")
	}
	if body(string(compose)) != body(cm.Data["nats.conf"]) {
		t.Error("docker-compose/nats.conf and kubernetes/base/nats/configmap.yml differ")
	}
	for _, user := range []string{"commerce", "inventory", "notification", "pos"} {
		if !strings.Contains(string(compose), "_INBOX_"+user+".>") {
			t.Errorf("no own inbox for %s", user)
		}
	}
}

// Images of the local registry are never pulled ("local/zero7-api" would come from Docker Hub).
func TestLocalReleaseNeverPulled(t *testing.T) {
	if env := (Release{Registry: LocalRegistry, Tag: "ci"}).Env(); !slices.Contains(env, "ZERO7_PULL_POLICY=never") {
		t.Errorf("local release env = %v", env)
	}
	if env := (Release{Registry: DefaultRegistry, Tag: "ci"}).Env(); slices.Contains(env, "ZERO7_PULL_POLICY=never") {
		t.Errorf("registry release env = %v", env)
	}
}

// Changed settings in a ConfigMap roll the deployments that read it.
func TestAnnotateConfig(t *testing.T) {
	render := func(url string) []byte {
		in := "kind: ConfigMap\nmetadata: {name: zero7-shop}\ndata: {SITE_URL: " + url + "}\n---\n" +
			"kind: Deployment\nmetadata: {name: zero7-shop}\nspec:\n  template:\n    metadata: {}\n" +
			"    spec:\n      containers:\n        - envFrom: [{configMapRef: {name: zero7-shop}}]\n---\n" +
			"kind: Deployment\nmetadata: {name: zero7-pos-app}\nspec:\n  template:\n    metadata: {}\n    spec: {containers: [{name: a}]}\n"
		out, err := annotateConfig([]byte(in))
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	a, b := render("https://a.example"), render("https://b.example")
	nats, err := annotateConfig([]byte("kind: ConfigMap\nmetadata: {name: zero7-nats}\ndata: {nats.conf: x}\n---\n" +
		"kind: StatefulSet\nmetadata: {name: zero7-nats}\nspec:\n  template:\n    metadata: {}\n" +
		"    spec: {volumes: [{name: c, configMap: {name: zero7-nats}}]}\n"))
	if err != nil || !bytes.Contains(nats, []byte(ConfigAnnotation)) {
		t.Errorf("NATS configuration not annotated: %v\n%s", err, nats)
	}
	db, err := annotateConfig([]byte("kind: ConfigMap\nmetadata: {name: zero7-db}\ndata: {pg_hba.conf: x}\n---\n" +
		"kind: StatefulSet\nmetadata: {name: zero7-db}\nspec:\n  template:\n    metadata: {}\n" +
		"    spec: {volumes: [{name: hba, configMap: {name: zero7-db}}]}\n"))
	if err != nil || !bytes.Contains(db, []byte(ConfigAnnotation)) {
		t.Errorf("database configuration not annotated: %v\n%s", err, db)
	}
	if bytes.Count(a, []byte(ConfigAnnotation)) != 1 {
		t.Fatalf("want one annotated deployment:\n%s", a)
	}
	if bytes.Equal(a, b) || !bytes.Equal(a, render("https://a.example")) {
		t.Error("digest does not follow the ConfigMap data")
	}
}

func TestCheckPartOf(t *testing.T) {
	ok := "kind: Service\nmetadata:\n  name: a\n  labels: {app.kubernetes.io/part-of: zero7}\n---\n" +
		"kind: CronJob\nmetadata:\n  name: b\n  labels:\n    app.kubernetes.io/part-of: zero7\n"
	ok += "---\nkind: Namespace\nmetadata: {name: zero7}\n" + // managed by the platform on APPUiO
		"---\nkind: ConfigMap\nmetadata: {name: amazon-vpc-cni, namespace: kube-system}\n" // platform object
	if err := CheckPartOf([]byte(ok)); err != nil {
		t.Errorf("ok manifests: %v", err)
	}
	bad := ok + "---\nkind: StatefulSet\nmetadata: {name: zero7-s3, namespace: zero7}\n---\n" +
		"kind: Route\nmetadata: {name: r, labels: {app.kubernetes.io/part-of: other}}\n"
	err := CheckPartOf([]byte(bad))
	if err == nil || !strings.Contains(err.Error(), "StatefulSet/zero7-s3") || !strings.Contains(err.Error(), "Route/r") {
		t.Errorf("want both objects named, got %v", err)
	}
}
