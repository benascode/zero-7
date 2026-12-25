package cli

import (
	"context"
	"net/url"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/kube"
)

// cluster is what zero7ctl needs from a Kubernetes or OpenShift cluster (kube.Client; tests
// fake it).
type cluster interface {
	deploy.Cluster
	Host() string
	WhoAmI(ctx context.Context) (string, error)
	CanI(ctx context.Context, verb, group, resource, ns string) (bool, error)
	Get(ctx context.Context, gvr schema.GroupVersionResource, ns, name string) (*unstructured.Unstructured, bool, error)
	CreateNamespace(ctx context.Context, name string) error
	DeleteNamespace(ctx context.Context, name string) error
	NamespaceGone(ctx context.Context, name string) (bool, error)
	Exec(ctx context.Context, ns, deployment string, command []string) ([]byte, error)
	SyncExternalSecrets(ctx context.Context, ns, selector, id string, want map[string]string, timeout time.Duration) error
	RestartStatefulSets(ctx context.Context, ns, selector, id string) error
	RestartDeployments(ctx context.Context, ns, selector, id string) error
	WaitStatefulSets(ctx context.Context, ns, selector string, timeout time.Duration) error
}

// connect opens the cluster of a target; replaced in tests.
var connect = func(target, kubeContext string) (cluster, error) {
	c, err := kube.Connect(target, kubeContext)
	if err != nil {
		return nil, err
	}
	return c, nil
}

var (
	gvrDeployment    = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "deployments"}
	gvrRoute         = schema.GroupVersionResource{Group: "route.openshift.io", Version: "v1", Resource: "routes"}
	gvrCRD           = schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
	gvrIngressConfig = schema.GroupVersionResource{Group: "config.openshift.io", Version: "v1", Resource: "ingresses"}
	gvrNamespace     = schema.GroupVersionResource{Version: "v1", Resource: "namespaces"}
)

// routeDomain is the route domain of an OpenShift cluster: from its ingress configuration,
// or, where that is not readable (APPUiO Cloud), derived from the API address
// https://api.<cluster>:6443 -> apps.<cluster>.
func routeDomain(ctx context.Context, c cluster) string {
	if obj, ok, err := c.Get(ctx, gvrIngressConfig, "", "cluster"); err == nil && ok {
		if d, _, _ := unstructured.NestedString(obj.Object, "spec", "domain"); d != "" {
			return d
		}
	}
	return domainFromServer(c.Host())
}

func domainFromServer(server string) string {
	u, err := url.Parse(server)
	if err != nil {
		return ""
	}
	host, ok := strings.CutPrefix(u.Hostname(), "api.")
	if !ok || !strings.Contains(host, ".") {
		return ""
	}
	return "apps." + host
}
