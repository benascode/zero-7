// Package deploy renders the Kustomize overlays and rolls zero-7 out to a target.
package deploy

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// Target is a deployment target: a Kustomize overlay or the Compose stack.
type Target string

// Supported targets.
const (
	OnPrem    Target = "onprem"
	AWS       Target = "aws"
	Azure     Target = "azure"
	GCP       Target = "gcp"
	OpenShift Target = "openshift"
	Compose   Target = "compose"
)

// Targets lists every supported target in a stable order.
var Targets = []Target{AWS, Azure, GCP, OpenShift, OnPrem, Compose}

// Images are the container images built by CI, named as in the Kustomize base.
var Images = []string{"zero7-api", "zero7-shop", "zero7-pos-app", "zero7-inventory", "zero7-notification", "zero7-pos"}

// DefaultRegistry is where CI publishes the images.
const DefaultRegistry = "ghcr.io/benascode/zero-7"

// Namespace is the Kubernetes namespace of all workloads.
const Namespace = "zero7"

var (
	tagPattern      = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
	registryPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?(/[a-z0-9]+([._-][a-z0-9]+)*)*$`)
)

// ParseTarget validates a target name.
func ParseTarget(s string) (Target, error) {
	t := Target(strings.ToLower(strings.TrimSpace(s)))
	if slices.Contains(Targets, t) {
		return t, nil
	}
	names := make([]string, len(Targets))
	for i, v := range Targets {
		names[i] = string(v)
	}
	return "", fmt.Errorf("unknown target %q (one of: %s)", s, strings.Join(names, ", "))
}

// IsKubernetes reports whether the target is a Kustomize overlay.
func (t Target) IsKubernetes() bool { return t != Compose && t != "" }

// Release identifies the images to roll out.
type Release struct {
	Registry string
	Tag      string
	// Digests pin images (name -> sha256:...) after their signatures were verified.
	Digests map[string]string
}

// Validate checks registry and tag against the OCI reference grammar.
func (r Release) Validate() error {
	if !registryPattern.MatchString(r.Registry) {
		return fmt.Errorf("invalid registry %q", r.Registry)
	}
	if !tagPattern.MatchString(r.Tag) {
		return fmt.Errorf("invalid image tag %q", r.Tag)
	}
	if r.Tag == "latest" {
		return fmt.Errorf("image tag %q is not allowed: deploy an immutable tag (git SHA or version)", r.Tag)
	}
	for name, d := range r.Digests {
		if !slices.Contains(Images, name) || !digestPattern.MatchString(d) {
			return fmt.Errorf("invalid digest %q for %q", d, name)
		}
	}
	return nil
}

// Image returns the full reference of one image, with its digest when pinned.
func (r Release) Image(name string) string {
	ref := r.Registry + "/" + name + ":" + r.Tag
	if d := r.Digests[name]; d != "" {
		ref += "@" + d
	}
	return ref
}

// Env is the release for docker compose: registry, tag and one digest variable per image
// (empty when not pinned), as used by the image lines of compose.yml.
func (r Release) Env() []string {
	env := []string{"ZERO7_REGISTRY=" + r.Registry, "ZERO7_TAG=" + r.Tag}
	if r.Registry == LocalRegistry {
		// Built on this host: "local/zero7-*" must never be pulled (Docker Hub would serve it).
		env = append(env, "ZERO7_PULL_POLICY=never")
	}
	for _, img := range Images {
		v := ""
		if d := r.Digests[img]; d != "" {
			v = "@" + d
		}
		env = append(env, DigestEnv(img)+"="+v)
	}
	return env
}

// DigestEnv is the compose variable of an image's digest: zero7-pos-app -> ZERO7_POS_APP_DIGEST.
func DigestEnv(image string) string {
	return "ZERO7_" + strings.ToUpper(strings.ReplaceAll(strings.TrimPrefix(image, "zero7-"), "-", "_")) + "_DIGEST"
}
