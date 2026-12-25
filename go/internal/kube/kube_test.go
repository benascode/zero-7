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
