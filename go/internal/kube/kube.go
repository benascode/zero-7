// Package kube is the Kubernetes client built into zero7ctl: no kubectl or oc needed. It
// renders kustomizations, applies manifests server-side, waits for rollouts and jobs and runs
// commands in pods.
package kube

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	authnv1 "k8s.io/api/authentication/v1"
	authzv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	utilyaml "k8s.io/apimachinery/pkg/util/yaml"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
	"k8s.io/client-go/tools/remotecommand"
)

// FieldManager owns the fields zero7ctl applies (server-side apply).
const FieldManager = "zero7ctl"

// ConfigFile is the kubeconfig zero7ctl writes itself for a target (openshift login, azure
// setup); replaced in tests.
var ConfigFile = func(target string) string {
	dir, err := os.UserConfigDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "zero7ctl", target+".kubeconfig")
}

// Client talks to one cluster.
type Client struct {
	Config  *rest.Config
	typed   kubernetes.Interface
	dynamic dynamic.Interface
	mapper  meta.ResettableRESTMapper
}

// Connect opens a client for a target: with zero7ctl's own kubeconfig of the target when it
// exists (zero7ctl openshift login, azure setup: the explicit sign-in wins), else the usual
// kubeconfig (KUBECONFIG, ~/.kube/config). contextName selects a context (empty = current).
func Connect(target, contextName string) (*Client, error) {
	rules := clientcmd.NewDefaultClientConfigLoadingRules()
	if own := ConfigFile(target); own != "" {
		// Only a missing file falls back: an unreadable one must not switch the cluster.
		if _, err := os.Stat(own); err == nil {
			rules = &clientcmd.ClientConfigLoadingRules{ExplicitPath: own}
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, fmt.Errorf("login of zero7ctl: %w", err)
		}
	}
	cfg, err := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules,
		&clientcmd.ConfigOverrides{CurrentContext: contextName}).ClientConfig()
	if err != nil {
		if clientcmd.IsEmptyConfig(err) {
			return nil, fmt.Errorf("not signed in to a cluster: run zero7ctl %s login (or set up a kubeconfig)", target)
		}
		return nil, err
	}
	return New(cfg)
}

// New opens a client for a REST configuration.
func New(cfg *rest.Config) (*Client, error) {
	cfg = rest.CopyConfig(cfg)
	cfg.UserAgent = "zero7ctl"
	// Applies of many objects and waits poll: the default 5 requests/s are too slow.
	cfg.QPS, cfg.Burst = 50, 100
	typed, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return nil, err
	}
	disc, err := discovery.NewDiscoveryClientForConfig(cfg)
	if err != nil {
		return nil, err
	}
	return &Client{Config: cfg, typed: typed, dynamic: dyn,
		mapper: restmapper.NewDeferredDiscoveryRESTMapper(memory.NewMemCacheClient(disc))}, nil
}

// WriteConfig stores a token login as zero7ctl's own kubeconfig (mode 0600).
func WriteConfig(path, server, token string, caData []byte) error {
	cfg := clientcmdapi.NewConfig()
	cfg.Clusters["zero7"] = &clientcmdapi.Cluster{Server: server, CertificateAuthorityData: caData}
	cfg.AuthInfos["zero7"] = &clientcmdapi.AuthInfo{Token: token}
	cfg.Contexts["zero7"] = &clientcmdapi.Context{Cluster: "zero7", AuthInfo: "zero7", Namespace: "zero7"}
	cfg.CurrentContext = "zero7"
	data, err := clientcmd.Write(*cfg)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".kubeconfig-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// Host is the API server address.
func (c *Client) Host() string { return c.Config.Host }

// WhoAmI is the user name the cluster sees.
func (c *Client) WhoAmI(ctx context.Context) (string, error) {
	r, err := c.typed.AuthenticationV1().SelfSubjectReviews().Create(ctx, &authnv1.SelfSubjectReview{}, metav1.CreateOptions{})
	if err != nil {
		return "", err
	}
	return r.Status.UserInfo.Username, nil
}

// CanI asks the cluster whether the user may do verb on resource (group may be "") in ns.
func (c *Client) CanI(ctx context.Context, verb, group, resource, ns string) (bool, error) {
	r, err := c.typed.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, &authzv1.SelfSubjectAccessReview{
		Spec: authzv1.SelfSubjectAccessReviewSpec{ResourceAttributes: &authzv1.ResourceAttributes{
			Verb: verb, Group: group, Resource: resource, Namespace: ns}},
	}, metav1.CreateOptions{})
	if err != nil {
		return false, err
	}
	return r.Status.Allowed, nil
}

// Get reads one object (ns "" for cluster objects). found is false when it does not exist or
// the user may not see it (forbidden): probes treat both as "not there".
func (c *Client) Get(ctx context.Context, gvr schema.GroupVersionResource, ns, name string) (obj *unstructured.Unstructured, found bool, err error) {
	var r dynamic.ResourceInterface = c.dynamic.Resource(gvr)
	if ns != "" {
		r = c.dynamic.Resource(gvr).Namespace(ns)
	}
	obj, err = r.Get(ctx, name, metav1.GetOptions{})
	switch {
	case err == nil:
		return obj, true, nil
	case apierrors.IsNotFound(err) || apierrors.IsForbidden(err) || meta.IsNoMatchError(err):
		return nil, false, nil
	}
	return nil, false, err
}

// List lists objects of a resource (ns "" for cluster objects or all namespaces).
func (c *Client) List(ctx context.Context, gvr schema.GroupVersionResource, ns, selector string) ([]unstructured.Unstructured, error) {
	var r dynamic.ResourceInterface = c.dynamic.Resource(gvr)
	if ns != "" {
		r = c.dynamic.Resource(gvr).Namespace(ns)
	}
	l, err := r.List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return nil, err
	}
	return l.Items, nil
}

// Secret reads a Secret; found is false when it does not exist.
func (c *Client) Secret(ctx context.Context, ns, name string) (map[string][]byte, bool, error) {
	s, err := c.typed.CoreV1().Secrets(ns).Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return s.Data, true, nil
}

// CreateNamespace creates a namespace with create, not apply: platforms such as APPUiO
// refuse server-side apply of namespaces. An existing one is fine.
func (c *Client) CreateNamespace(ctx context.Context, name string) error {
	_, err := c.typed.CoreV1().Namespaces().Create(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: name}}, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// DeleteNamespace starts the deletion of a namespace (gone already is fine).
func (c *Client) DeleteNamespace(ctx context.Context, name string) error {
	err := c.typed.CoreV1().Namespaces().Delete(ctx, name, metav1.DeleteOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	return err
}

// NamespaceGone reports whether a namespace no longer exists for the user. On OpenShift the
// rights of a project go with it: then the project list of the user decides.
func (c *Client) NamespaceGone(ctx context.Context, name string) (bool, error) {
	_, err := c.typed.CoreV1().Namespaces().Get(ctx, name, metav1.GetOptions{})
	switch {
	case apierrors.IsNotFound(err):
		return true, nil
	case err == nil:
		return false, nil
	case !apierrors.IsForbidden(err):
		return false, err
	}
	projects, err := c.List(ctx, schema.GroupVersionResource{Group: "project.openshift.io", Version: "v1", Resource: "projects"}, "", "")
	if err != nil {
		return false, fmt.Errorf("namespace %s: %w", name, err)
	}
	for _, p := range projects {
		if p.GetName() == name {
			return false, nil
		}
	}
	return true, nil
}

// Apply applies multi-document YAML server-side (zero7ctl owns the fields, conflicts are
// taken over), one object after the other in the given order.
func (c *Client) Apply(ctx context.Context, manifests []byte) error {
	objs, err := Decode(manifests)
	if err != nil {
		return err
	}
	for _, obj := range objs {
		if err := c.applyOne(ctx, obj); err != nil {
			return fmt.Errorf("apply %s/%s: %w", obj.GetKind(), obj.GetName(), err)
		}
	}
	return nil
}

func (c *Client) applyOne(ctx context.Context, obj *unstructured.Unstructured) error {
	gvk := obj.GroupVersionKind()
	m, err := c.mapper.RESTMapping(gvk.GroupKind(), gvk.Version)
	if meta.IsNoMatchError(err) {
		// A CRD applied a moment ago: discovery must be read again.
		c.mapper.Reset()
		m, err = c.mapper.RESTMapping(gvk.GroupKind(), gvk.Version)
	}
	if err != nil {
		return err
	}
	var r dynamic.ResourceInterface = c.dynamic.Resource(m.Resource)
	if m.Scope.Name() == meta.RESTScopeNameNamespace {
		ns := obj.GetNamespace()
		if ns == "" {
			ns = "default"
		}
		r = c.dynamic.Resource(m.Resource).Namespace(ns)
	}
	_, err = r.Apply(ctx, obj.GetName(), obj, metav1.ApplyOptions{FieldManager: FieldManager, Force: true})
	return err
}

// Decode splits multi-document YAML (or JSON) into objects; empty documents are skipped.
func Decode(manifests []byte) ([]*unstructured.Unstructured, error) {
	dec := utilyaml.NewYAMLOrJSONDecoder(bytes.NewReader(manifests), 4096)
	var objs []*unstructured.Unstructured
	for {
		var m map[string]any
		if err := dec.Decode(&m); err != nil {
			if errors.Is(err, io.EOF) {
				return objs, nil
			}
			return nil, fmt.Errorf("parse manifests: %w", err)
		}
		if len(m) == 0 {
			continue
		}
		if list, ok := m["items"].([]any); ok && strings.HasSuffix(fmt.Sprint(m["kind"]), "List") {
			for _, it := range list {
				if im, ok := it.(map[string]any); ok {
					objs = append(objs, &unstructured.Unstructured{Object: im})
				}
			}
			continue
		}
		objs = append(objs, &unstructured.Unstructured{Object: m})
	}
}

// DeleteJobs deletes the jobs matching selector with their pods and waits until they are gone.
func (c *Client) DeleteJobs(ctx context.Context, ns, selector string, timeout time.Duration) error {
	jobs := c.typed.BatchV1().Jobs(ns)
	l, err := jobs.List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return err
	}
	// One by one like kubectl: deletecollection is a right of its own.
	fg := metav1.DeletePropagationForeground
	for _, j := range l.Items {
		if err := jobs.Delete(ctx, j.Name, metav1.DeleteOptions{PropagationPolicy: &fg}); err != nil && !apierrors.IsNotFound(err) {
			return err
		}
	}
	return poll(ctx, timeout, "jobs "+selector+" to be deleted", func(ctx context.Context) (bool, error) {
		l, err := jobs.List(ctx, metav1.ListOptions{LabelSelector: selector})
		if err != nil {
			return false, err
		}
		return len(l.Items) == 0, nil
	})
}

// WaitJobs waits until every job matching selector has completed; a failed one is an error.
func (c *Client) WaitJobs(ctx context.Context, ns, selector string, timeout time.Duration) error {
	return poll(ctx, timeout, "jobs "+selector, func(ctx context.Context) (bool, error) {
		l, err := c.typed.BatchV1().Jobs(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
		if err != nil {
			return false, err
		}
		if len(l.Items) == 0 {
			return false, nil
		}
		// Failures first: a failed job is reported even while others still run.
		all := true
		for _, j := range l.Items {
			complete := false
			for _, cond := range j.Status.Conditions {
				if cond.Status != corev1.ConditionTrue {
					continue
				}
				switch cond.Type {
				case "Failed":
					return false, fmt.Errorf("job %s failed: %s %s%s", j.Name, cond.Reason, cond.Message, c.jobLog(ctx, ns, j.Name))
				case "Complete":
					complete = true
				}
			}
			all = all && complete
		}
		return all, nil
	})
}

// jobLog is the end of the log of a job's last pod (empty when there is none).
func (c *Client) jobLog(ctx context.Context, ns, job string) string {
	// Bounded in time (one deadline for both requests) and size: the failure is reported anyway.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	pods, err := c.typed.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: "batch.kubernetes.io/job-name=" + job})
	if err != nil || len(pods.Items) == 0 {
		return ""
	}
	last := pods.Items[0]
	for _, p := range pods.Items {
		if p.CreationTimestamp.After(last.CreationTimestamp.Time) {
			last = p
		}
	}
	lines, limit := int64(20), int64(16384)
	b, err := c.typed.CoreV1().Pods(ns).GetLogs(last.Name, &corev1.PodLogOptions{TailLines: &lines, LimitBytes: &limit}).DoRaw(ctx)
	b = bytes.TrimSpace(b)
	if err != nil || len(b) == 0 {
		return ""
	}
	// Bounded: the end of the log, at most 4 KiB (the apps log no secrets).
	if len(b) > 4096 {
		b = b[len(b)-4096:]
	}
	return "\nlast log lines of " + last.Name + ":\n" + string(b)
}

// WaitDeployments waits until every deployment matching selector has rolled out.
func (c *Client) WaitDeployments(ctx context.Context, ns, selector string, timeout time.Duration) error {
	return poll(ctx, timeout, "deployments "+selector, func(ctx context.Context) (bool, error) {
		l, err := c.typed.AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
		if err != nil {
			return false, err
		}
		if len(l.Items) == 0 {
			return false, nil // not created yet: none is no rollout
		}
		all := true
		for _, d := range l.Items {
			want := int32(1)
			if d.Spec.Replicas != nil {
				want = *d.Spec.Replicas
			}
			s := d.Status
			// A stalled rollout fails at once (checked before readiness, which it never reaches).
			if s.ObservedGeneration >= d.Generation {
				for _, cond := range s.Conditions {
					if cond.Type == "Progressing" && cond.Reason == "ProgressDeadlineExceeded" {
						return false, fmt.Errorf("deployment %s: %s", d.Name, cond.Message)
					}
				}
			}
			if s.ObservedGeneration < d.Generation || s.UpdatedReplicas < want || s.Replicas > s.UpdatedReplicas ||
				s.AvailableReplicas < s.UpdatedReplicas {
				all = false
			}
		}
		return all, nil
	})
}

// WaitStatefulSet waits until a statefulset has rolled out all its pods.
func (c *Client) WaitStatefulSet(ctx context.Context, ns, name string, timeout time.Duration) error {
	return poll(ctx, timeout, "statefulset "+name, func(ctx context.Context) (bool, error) {
		s, err := c.typed.AppsV1().StatefulSets(ns).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return false, err
		}
		want := int32(1)
		if s.Spec.Replicas != nil {
			want = *s.Spec.Replicas
		}
		st := s.Status
		return st.ObservedGeneration >= s.Generation && st.ReadyReplicas >= want && st.UpdatedReplicas >= want &&
			(st.UpdateRevision == "" || st.CurrentRevision == st.UpdateRevision), nil
	})
}

// RestartStatefulSets and RestartDeployments restart the workloads matching selector (as
// kubectl rollout restart: a pod template annotation), e.g. to read rotated secrets. The same id
// again changes nothing, so a repeated step does not restart a second time.
func (c *Client) RestartStatefulSets(ctx context.Context, ns, selector, id string) error {
	l, err := c.typed.AppsV1().StatefulSets(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return err
	}
	patch, err := restartPatch(id)
	if err != nil {
		return err
	}
	for _, s := range l.Items {
		if _, err := c.typed.AppsV1().StatefulSets(ns).Patch(ctx, s.Name, types.MergePatchType, patch,
			metav1.PatchOptions{FieldManager: FieldManager}); err != nil {
			return fmt.Errorf("restart statefulset %s: %w", s.Name, err)
		}
	}
	return nil
}

// RestartDeployments restarts the deployments matching selector, like RestartStatefulSets.
func (c *Client) RestartDeployments(ctx context.Context, ns, selector, id string) error {
	l, err := c.typed.AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return err
	}
	patch, err := restartPatch(id)
	if err != nil {
		return err
	}
	for _, d := range l.Items {
		if _, err := c.typed.AppsV1().Deployments(ns).Patch(ctx, d.Name, types.MergePatchType, patch,
			metav1.PatchOptions{FieldManager: FieldManager}); err != nil {
			return fmt.Errorf("restart deployment %s: %w", d.Name, err)
		}
	}
	return nil
}

func restartPatch(id string) ([]byte, error) {
	return json.Marshal(map[string]any{"spec": map[string]any{"template": map[string]any{
		"metadata": map[string]any{"annotations": map[string]string{RestartedAt: id}}}}})
}

// RestartedAt is the pod template annotation of RestartStatefulSets and RestartDeployments.
const RestartedAt = "zero7ctl/restarted-at"

// WaitStatefulSets waits until every statefulset matching selector has rolled out.
func (c *Client) WaitStatefulSets(ctx context.Context, ns, selector string, timeout time.Duration) error {
	l, err := c.typed.AppsV1().StatefulSets(ns).List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return err
	}
	for _, s := range l.Items {
		if err := c.WaitStatefulSet(ctx, ns, s.Name, timeout); err != nil {
			return err
		}
	}
	return nil
}

var externalSecrets = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "externalsecrets"}

// SyncExternalSecrets makes External Secrets read the store now (annotation force-sync, value
// id) and waits until the Kubernetes Secret of every ExternalSecret matching selector holds the
// value want gives for each remote key it reads (keys want does not know are not checked). It
// fails without an ExternalSecret, or when one of the remote keys of want is read by none.
func (c *Client) SyncExternalSecrets(ctx context.Context, ns, selector, id string, want map[string]string, timeout time.Duration) error {
	patch, err := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]string{"force-sync": id}}})
	if err != nil {
		return err
	}
	res := c.dynamic.Resource(externalSecrets).Namespace(ns)
	l, err := res.List(ctx, metav1.ListOptions{LabelSelector: selector})
	if err != nil {
		return err
	}
	if len(l.Items) == 0 {
		return fmt.Errorf("no ExternalSecret %s in %s", selector, ns)
	}
	type check struct{ secret, key, remote string }
	var checks []check
	seen := map[string]bool{}
	for _, es := range l.Items {
		if _, err := res.Patch(ctx, es.GetName(), types.MergePatchType, patch,
			metav1.PatchOptions{FieldManager: FieldManager}); err != nil {
			return fmt.Errorf("sync %s: %w", es.GetName(), err)
		}
		target, _, _ := unstructured.NestedString(es.Object, "spec", "target", "name")
		if target == "" {
			target = es.GetName()
		}
		data, _, _ := unstructured.NestedSlice(es.Object, "spec", "data")
		for _, d := range data {
			m, _ := d.(map[string]any)
			key, _, _ := unstructured.NestedString(m, "secretKey")
			remote, _, _ := unstructured.NestedString(m, "remoteRef", "key")
			if _, ok := want[remote]; ok && key != "" {
				checks = append(checks, check{target, key, remote})
				seen[remote] = true
			}
		}
	}
	for remote := range want {
		if !seen[remote] {
			return fmt.Errorf("no ExternalSecret reads %s", remote)
		}
	}
	return poll(ctx, timeout, "external secrets "+selector, func(ctx context.Context) (bool, error) {
		for _, ch := range checks {
			data, ok, err := c.Secret(ctx, ns, ch.secret)
			if err != nil {
				return false, err
			}
			if !ok || string(data[ch.key]) != want[ch.remote] {
				return false, nil
			}
		}
		return true, nil
	})
}

// Exec runs a command in a running pod of a deployment and returns its output.
func (c *Client) Exec(ctx context.Context, ns, deployment string, command []string) ([]byte, error) {
	d, err := c.typed.AppsV1().Deployments(ns).Get(ctx, deployment, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	sel, err := metav1.LabelSelectorAsSelector(d.Spec.Selector)
	if err != nil {
		return nil, err
	}
	pods, err := c.typed.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: sel.String(),
		FieldSelector: "status.phase=Running"})
	if err != nil {
		return nil, err
	}
	// A ready pod that is not shutting down (after a rollout the old ones may still run).
	var pod *corev1.Pod
	for i, p := range pods.Items {
		if p.DeletionTimestamp == nil && podReady(&p) {
			pod = &pods.Items[i]
			break
		}
	}
	if pod == nil {
		return nil, fmt.Errorf("deployment %s has no ready pod", deployment)
	}
	req := c.typed.CoreV1().RESTClient().Post().Resource("pods").Namespace(ns).Name(pod.Name).
		SubResource("exec").VersionedParams(&corev1.PodExecOptions{
		Container: d.Spec.Template.Spec.Containers[0].Name, Command: command, Stdout: true, Stderr: true,
	}, parameterCodec)
	exec, err := remotecommand.NewSPDYExecutor(c.Config, "POST", req.URL())
	if err != nil {
		return nil, err
	}
	var out, errOut bytes.Buffer
	if err := exec.StreamWithContext(ctx, remotecommand.StreamOptions{Stdout: &out, Stderr: &errOut}); err != nil {
		return append(out.Bytes(), errOut.Bytes()...), err
	}
	return out.Bytes(), nil
}

func podReady(p *corev1.Pod) bool {
	for _, c := range p.Status.Conditions {
		if c.Type == corev1.PodReady {
			return c.Status == corev1.ConditionTrue
		}
	}
	return false
}

// poll checks done every two seconds until it is true, fails or the timeout passes; done gets
// a context that ends with the timeout, so a hanging request cannot outlast it.
func poll(parent context.Context, timeout time.Duration, what string, done func(context.Context) (bool, error)) error {
	if timeout <= 0 {
		timeout = 10 * time.Minute
	}
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	timedOut := func() error {
		if err := parent.Err(); err != nil {
			return err // cancelled by the caller (Ctrl-C), not a timeout
		}
		return fmt.Errorf("timed out after %s waiting for %s", timeout, what)
	}
	for {
		ok, err := done(ctx)
		if err != nil {
			// A found failure stays the answer; only an error of the deadline is a timeout.
			if ctx.Err() != nil && errors.Is(err, ctx.Err()) {
				return timedOut()
			}
			return err
		}
		if ok {
			return nil
		}
		select {
		case <-ctx.Done():
			return timedOut()
		case <-time.After(PollInterval):
		}
	}
}

// PollInterval is the pause between status checks; replaced in tests.
var PollInterval = 2 * time.Second
