package kube

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"helm.sh/helm/v4/pkg/action"
	"helm.sh/helm/v4/pkg/chart/v2/loader"
	helmkube "helm.sh/helm/v4/pkg/kube"
	"helm.sh/helm/v4/pkg/storage/driver"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"
)

// Chart is a pinned Helm chart: a .tgz at URL, or an OCI chart layer (Registry, Repository)
// on Docker Hub; SHA256 is the digest of the archive either way.
type Chart struct {
	Release, Namespace string
	URL                string
	Repository         string // Docker Hub repository of an OCI chart, e.g. envoyproxy/gateway-helm
	SHA256             string
	Values             map[string]any
}

// chartHTTP fetches the charts; replaced in tests.
var chartHTTP = &http.Client{Timeout: 5 * time.Minute}

// fetch downloads the chart archive and checks its digest.
func (ch Chart) fetch(ctx context.Context) ([]byte, error) {
	url, token := ch.URL, ""
	if ch.Repository != "" {
		var err error
		if token, err = dockerHubToken(ctx, ch.Repository); err != nil {
			return nil, err
		}
		url = "https://registry-1.docker.io/v2/" + ch.Repository + "/blobs/sha256:" + ch.SHA256
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	if token != "" {
		// Go drops it on the redirect to the blob storage (another host).
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := chartHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("chart %s: %s", ch.Release, resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(data)
	if got := hex.EncodeToString(sum[:]); got != ch.SHA256 {
		return nil, fmt.Errorf("chart %s: checksum %s, want %s", ch.Release, got, ch.SHA256)
	}
	return data, nil
}

func dockerHubToken(ctx context.Context, repo string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://auth.docker.io/token?service=registry.docker.io&scope=repository:"+repo+":pull", nil)
	if err != nil {
		return "", err
	}
	resp, err := chartHTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("registry token: %s", resp.Status)
	}
	var t struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&t); err != nil {
		return "", err
	}
	return t.Token, nil
}

// InstallChart installs or upgrades a pinned chart (as helm upgrade --install --wait would) and
// waits until its workloads are ready.
func (c *Client) InstallChart(ctx context.Context, ch Chart, timeout time.Duration) error {
	data, err := ch.fetch(ctx)
	if err != nil {
		return err
	}
	chrt, err := loader.LoadArchive(bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("chart %s: %w", ch.Release, err)
	}
	cfg := action.NewConfiguration()
	// Helm's own progress lines would drown the output of zero7ctl.
	cfg.SetLogger(slog.NewTextHandler(io.Discard, nil))
	if err := cfg.Init(getter{c.Config, ch.Namespace}, ch.Namespace, "secret"); err != nil {
		return err
	}
	hist := action.NewHistory(cfg)
	hist.Max = 1
	if _, err := hist.Run(ch.Release); errors.Is(err, driver.ErrReleaseNotFound) {
		in := action.NewInstall(cfg)
		in.ReleaseName, in.Namespace, in.CreateNamespace = ch.Release, ch.Namespace, true
		in.WaitStrategy, in.WaitForJobs, in.Timeout = helmkube.StatusWatcherStrategy, true, timeout
		// Fields other managers set (e.g. CRDs a platform installed) are taken over, as in Apply.
		in.RollbackOnFailure, in.ForceConflicts = true, true
		_, err = in.RunWithContext(ctx, chrt, ch.Values)
		return err
	} else if err != nil {
		return err
	}
	up := action.NewUpgrade(cfg)
	up.Namespace = ch.Namespace
	up.WaitStrategy, up.WaitForJobs, up.Timeout = helmkube.StatusWatcherStrategy, true, timeout
	up.ResetValues, up.ForceConflicts = true, true // exactly the pinned values
	_, err = up.RunWithContext(ctx, ch.Release, chrt, ch.Values)
	return err
}

// getter hands the REST configuration to Helm.
type getter struct {
	cfg *rest.Config
	ns  string
}

func (g getter) ToRESTConfig() (*rest.Config, error) { return rest.CopyConfig(g.cfg), nil }

func (g getter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	d, err := discovery.NewDiscoveryClientForConfig(g.cfg)
	if err != nil {
		return nil, err
	}
	return memory.NewMemCacheClient(d), nil
}

func (g getter) ToRESTMapper() (meta.RESTMapper, error) {
	d, err := g.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}
	return restmapper.NewDeferredDiscoveryRESTMapper(d), nil
}

func (g getter) ToRawKubeConfigLoader() clientcmd.ClientConfig { return nsConfig(g) }

// nsConfig answers Helm's questions for the namespace; the connection comes from ToRESTConfig.
type nsConfig getter

func (n nsConfig) RawConfig() (clientcmdapi.Config, error) { return *clientcmdapi.NewConfig(), nil }
func (n nsConfig) ClientConfig() (*rest.Config, error)     { return rest.CopyConfig(n.cfg), nil }
func (n nsConfig) Namespace() (string, bool, error)        { return n.ns, true, nil }
func (n nsConfig) ConfigAccess() clientcmd.ConfigAccess    { return clientcmd.NewDefaultPathOptions() }
