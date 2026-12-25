package deploy

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/benascode/zero-7/go/internal/pki"
)

// fakeCluster records the steps of a rollout; failOn fails the step with that name.
type fakeCluster struct {
	steps   []string
	applied [][]byte
	secrets map[string]map[string][]byte
	failOn  string
}

func (f *fakeCluster) step(s string) error {
	f.steps = append(f.steps, s)
	if f.failOn != "" && strings.Contains(s, f.failOn) {
		return errors.New("boom")
	}
	return nil
}

func (f *fakeCluster) Apply(_ context.Context, m []byte) error {
	f.applied = append(f.applied, m)
	return f.step("apply")
}

func (f *fakeCluster) DeleteJobs(_ context.Context, _, sel string, _ time.Duration) error {
	return f.step("delete jobs " + sel)
}

func (f *fakeCluster) WaitJobs(_ context.Context, _, sel string, _ time.Duration) error {
	return f.step("wait jobs " + sel)
}

func (f *fakeCluster) WaitDeployments(_ context.Context, _, sel string, _ time.Duration) error {
	return f.step("wait deployments " + sel)
}

func (f *fakeCluster) WaitStatefulSet(_ context.Context, _, name string, _ time.Duration) error {
	return f.step("wait statefulset " + name)
}

func (f *fakeCluster) Secret(_ context.Context, _, name string) (map[string][]byte, bool, error) {
	d, ok := f.secrets[name]
	return d, ok, f.step("secret " + name)
}

func TestKubernetesApplyOrder(t *testing.T) {
	p, err := Split([]byte(manifests))
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeCluster{}
	var log bytes.Buffer
	k := Kubernetes{Cluster: f, MigrationTimeout: time.Minute, RolloutTimeout: 2 * time.Minute, Log: &log}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	want := []string{"apply", "secret zero7-nats-tls", "apply", "delete jobs", "apply", "wait statefulset zero7-nats",
		"wait jobs app.kubernetes.io/component=db-setup", "apply", "wait jobs app.kubernetes.io/component=migration",
		"apply", "wait deployments"}
	if len(f.steps) != len(want) {
		t.Fatalf("steps = %q, want %q", f.steps, want)
	}
	for i, s := range f.steps {
		if !strings.HasPrefix(s, want[i]) {
			t.Errorf("step %d = %s, want %s", i, s, want[i])
		}
	}
	if !bytes.Contains(f.applied[1], []byte(`"name":"zero7-nats-tls"`)) {
		t.Error("no NATS TLS secret created on a new cluster")
	}
	if strings.Contains(log.String(), "PRIVATE KEY") {
		t.Error("private key in the log")
	}
	if !bytes.Contains(f.applied[2], []byte("kind: ConfigMap")) || !bytes.Contains(f.applied[3], []byte("app.kubernetes.io/component: migration")) ||
		!bytes.Contains(f.applied[4], []byte("kind: Deployment")) {
		t.Error("phases applied in wrong order")
	}
	if !bytes.Contains(f.applied[4], []byte(NATSTLSAnnotation+": ")) {
		t.Error("deployments without the NATS certificate digest")
	}

	f = &fakeCluster{failOn: "component=db-setup"}
	k.Cluster = f
	if err := k.Apply(context.Background(), p); err == nil {
		t.Fatal("want error from failed db setup")
	}
	if len(f.applied) != 3 {
		t.Errorf("migrations applied after failed db setup: %d applies", len(f.applied))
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
	valid := map[string]map[string][]byte{NATSTLSSecret: data}
	f := &fakeCluster{secrets: valid}
	k := Kubernetes{Cluster: f, MigrationTimeout: time.Minute, RolloutTimeout: time.Minute, Log: io.Discard}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	for _, m := range f.applied {
		if bytes.Contains(m, []byte("zero7-nats-tls")) {
			t.Error("valid certificate replaced")
		}
	}
	apps := func(f *fakeCluster) []byte { return f.applied[len(f.applied)-1] }
	first := apps(f)
	// A retry with the same secret renders the same pod templates (no rollout).
	f = &fakeCluster{secrets: valid}
	k.Cluster = f
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, apps(f)) || !bytes.Contains(first, []byte(NATSTLSAnnotation)) {
		t.Error("same certificate, different pod templates")
	}

	// An expired (here: empty) one is replaced; the new digest rolls NATS and the services out.
	f = &fakeCluster{secrets: map[string]map[string][]byte{NATSTLSSecret: {}}}
	k.Cluster = f
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(first, apps(f)) {
		t.Error("renewed certificate, pod templates unchanged")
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
	f := &fakeCluster{}
	k := Kubernetes{Cluster: f, MigrationTimeout: time.Minute, RolloutTimeout: time.Minute, Log: io.Discard}
	if err := k.Apply(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	created := false
	for _, m := range f.applied {
		if bytes.Contains(m, []byte(`"name":"zero7-db-tls"`)) {
			created = true
		}
	}
	if !created {
		t.Error("no database TLS secret created")
	}
	// The database rollout is awaited after the event bus and before the db-setup job.
	var order []string
	for _, s := range f.steps {
		if strings.HasPrefix(s, "wait statefulset") || strings.HasPrefix(s, "wait jobs") && strings.Contains(s, "db-setup") {
			order = append(order, s)
		}
	}
	if want := []string{"wait statefulset zero7-nats", "wait statefulset zero7-db",
		"wait jobs app.kubernetes.io/component=db-setup"}; !slices.Equal(order, want) {
		t.Errorf("wait order = %q, want %q", order, want)
	}
	last := f.applied[len(f.applied)-1]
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

func TestSelect(t *testing.T) {
	in := []byte("kind: Job\nmetadata: {name: zero7-db-setup}\n---\nkind: Job\nmetadata: {name: zero7-api-migrate}\n---\n" +
		"kind: ConfigMap\nmetadata: {name: zero7-db-setup}\n")
	out, err := Select(in, func(_, name string) bool { return name == "zero7-db-setup" })
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(out), "---\n") != 2 || strings.Contains(string(out), "migrate") {
		t.Errorf("selected:\n%s", out)
	}
	if _, err := Select(in, func(string, string) bool { return false }); err == nil {
		t.Error("nothing selected is an error")
	}
}
