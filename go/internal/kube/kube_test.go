package kube

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/tools/clientcmd"
)

func init() { PollInterval = time.Millisecond }

func TestDecodeSkipsEmptyDocumentsAndSplitsLists(t *testing.T) {
	objs, err := Decode([]byte("---\nkind: ConfigMap\napiVersion: v1\nmetadata: {name: a}\n---\n\n---\n" +
		`{"kind":"List","apiVersion":"v1","items":[{"kind":"Secret","apiVersion":"v1","metadata":{"name":"b"}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(objs) != 2 || objs[0].GetName() != "a" || objs[1].GetKind() != "Secret" {
		t.Errorf("objects = %v", objs)
	}
	if _, err := Decode([]byte("kind: [")); err == nil {
		t.Error("want parse error")
	}
}

func job(name string, cond batchv1.JobConditionType) *batchv1.Job {
	j := &batchv1.Job{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "zero7", Labels: map[string]string{"c": "m"}}}
	if cond != "" {
		j.Status.Conditions = []batchv1.JobCondition{{Type: cond, Status: corev1.ConditionTrue, Reason: "r"}}
	}
	return j
}

func TestWaitJobs(t *testing.T) {
	ctx := context.Background()
	c := &Client{typed: fake.NewClientset(job("a", batchv1.JobComplete), job("b", batchv1.JobComplete))}
	if err := c.WaitJobs(ctx, "zero7", "c=m", time.Second); err != nil {
		t.Errorf("complete jobs: %v", err)
	}
	c = &Client{typed: fake.NewClientset(job("a", batchv1.JobComplete), job("b", batchv1.JobFailed))}
	if err := c.WaitJobs(ctx, "zero7", "c=m", time.Second); err == nil || !strings.Contains(err.Error(), "job b failed") {
		t.Errorf("failed job: %v", err)
	}
	c = &Client{typed: fake.NewClientset(job("a", ""))}
	if err := c.WaitJobs(ctx, "zero7", "c=m", 50*time.Millisecond); err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Errorf("running job: %v", err)
	}
	// A failed job behind a running one, and no jobs at all.
	c = &Client{typed: fake.NewClientset(job("a", ""), job("b", batchv1.JobFailed))}
	if err := c.WaitJobs(ctx, "zero7", "c=m", time.Second); err == nil || !strings.Contains(err.Error(), "job b failed") {
		t.Errorf("failed job behind a running one: %v", err)
	}
	if err := (&Client{typed: fake.NewClientset()}).WaitJobs(ctx, "zero7", "c=m", 50*time.Millisecond); err == nil {
		t.Error("no jobs counted as complete")
	}
	c = &Client{typed: fake.NewClientset(job("a", ""))}
	if err := c.DeleteJobs(ctx, "zero7", "c=m", time.Second); err != nil {
		t.Errorf("delete: %v", err)
	}
}

func TestWaitDeployments(t *testing.T) {
	two := int32(2)
	d := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "zero7", Generation: 2,
		Labels: map[string]string{"p": "z"}}, Spec: appsv1.DeploymentSpec{Replicas: &two}}
	d.Status = appsv1.DeploymentStatus{ObservedGeneration: 2, Replicas: 2, UpdatedReplicas: 2, AvailableReplicas: 2}
	c := &Client{typed: fake.NewClientset(d)}
	if err := c.WaitDeployments(context.Background(), "zero7", "p=z", time.Second); err != nil {
		t.Errorf("rolled out: %v", err)
	}
	d = d.DeepCopy()
	d.Status.UpdatedReplicas, d.Status.Replicas = 1, 3 // an old pod still runs
	c = &Client{typed: fake.NewClientset(d)}
	if err := c.WaitDeployments(context.Background(), "zero7", "p=z", 50*time.Millisecond); err == nil {
		t.Error("rolling update counted as done")
	}
	stalled := d.DeepCopy()
	stalled.Status.Conditions = []appsv1.DeploymentCondition{{Type: appsv1.DeploymentProgressing,
		Status: corev1.ConditionFalse, Reason: "ProgressDeadlineExceeded", Message: "too slow"}}
	c = &Client{typed: fake.NewClientset(stalled)}
	if err := c.WaitDeployments(context.Background(), "zero7", "p=z", time.Second); err == nil || !strings.Contains(err.Error(), "too slow") {
		t.Errorf("stalled rollout: %v", err)
	}
	if err := (&Client{typed: fake.NewClientset()}).WaitDeployments(context.Background(), "zero7", "p=z", 50*time.Millisecond); err == nil {
		t.Error("no deployments counted as rolled out")
	}
}

func TestWriteConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "zero7ctl", "openshift.kubeconfig")
	if err := WriteConfig(path, "https://api.example.ch:6443", "sha256~x", nil); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(path)
	if err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v, %v", fi, err)
	}
	cfg, err := clientcmd.LoadFromFile(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := cfg.Contexts[cfg.CurrentContext]
	if cfg.Clusters[ctx.Cluster].Server != "https://api.example.ch:6443" || cfg.AuthInfos[ctx.AuthInfo].Token != "sha256~x" {
		t.Errorf("config = %+v", cfg)
	}
}

func TestRestartWorkloads(t *testing.T) {
	label := map[string]string{"app.kubernetes.io/part-of": "zero7"}
	c := &Client{typed: fake.NewClientset(
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "zero7", Labels: label}},
		&appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: "nats", Namespace: "zero7", Labels: label}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "other", Namespace: "zero7"}},
	)}
	ctx := context.Background()
	sel := "app.kubernetes.io/part-of=zero7"
	if err := c.RestartStatefulSets(ctx, "zero7", sel, "42"); err != nil {
		t.Fatal(err)
	}
	d, _ := c.typed.AppsV1().Deployments("zero7").Get(ctx, "api", metav1.GetOptions{})
	s, _ := c.typed.AppsV1().StatefulSets("zero7").Get(ctx, "nats", metav1.GetOptions{})
	if s.Spec.Template.Annotations[RestartedAt] != "42" || d.Spec.Template.Annotations[RestartedAt] != "" {
		t.Error("statefulsets only")
	}
	if err := c.RestartDeployments(ctx, "zero7", sel, "42"); err != nil {
		t.Fatal(err)
	}
	d, _ = c.typed.AppsV1().Deployments("zero7").Get(ctx, "api", metav1.GetOptions{})
	o, _ := c.typed.AppsV1().Deployments("zero7").Get(ctx, "other", metav1.GetOptions{})
	if d.Spec.Template.Annotations[RestartedAt] != "42" || o.Spec.Template.Annotations[RestartedAt] != "" {
		t.Error("deployments of zero-7 only")
	}
}

func TestSyncExternalSecretsWaitsForTheValues(t *testing.T) {
	es := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
		"metadata": map[string]any{"name": "zero7-pos-secrets", "namespace": "zero7",
			"labels": map[string]any{"app.kubernetes.io/part-of": "zero7"}},
		"spec": map[string]any{"target": map[string]any{"name": "zero7-pos-secrets"},
			"data": []any{map[string]any{"secretKey": "DB_PASSWORD", "remoteRef": map[string]any{"key": "zero7-pos-db-password"}}}},
	}}
	scheme := k8sruntime.NewScheme()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(scheme,
		map[schema.GroupVersionResource]string{externalSecrets: "ExternalSecretList"}, es)
	secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "zero7-pos-secrets", Namespace: "zero7"},
		Data: map[string][]byte{"DB_PASSWORD": []byte("old")}}
	typed := fake.NewClientset(secret)
	c := &Client{typed: typed, dynamic: dyn}
	ctx := context.Background()
	sel := "app.kubernetes.io/part-of=zero7"
	want := map[string]string{"zero7-pos-db-password": "new"}
	if err := c.SyncExternalSecrets(ctx, "zero7", sel, "1", want, 50*time.Millisecond); err == nil {
		t.Error("an old value counts as synced")
	}
	got, _ := dyn.Resource(externalSecrets).Namespace("zero7").Get(ctx, "zero7-pos-secrets", metav1.GetOptions{})
	if got.GetAnnotations()["force-sync"] != "1" {
		t.Error("no force-sync")
	}
	secret.Data["DB_PASSWORD"] = []byte("new")
	if _, err := typed.CoreV1().Secrets("zero7").Update(ctx, secret, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := c.SyncExternalSecrets(ctx, "zero7", sel, "1", want, time.Second); err != nil {
		t.Error(err)
	}
	if err := c.SyncExternalSecrets(ctx, "zero7", sel, "1", map[string]string{"zero7-other": "x"}, time.Second); err == nil {
		t.Error("a remote key nobody reads")
	}
	if err := c.SyncExternalSecrets(ctx, "zero7", "a=b", "1", want, time.Second); err == nil {
		t.Error("no ExternalSecret at all")
	}
}
