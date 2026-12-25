package deploy

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"

	"github.com/benascode/zero-7/go/internal/kube"
)

// Cmd is one external command.
type Cmd struct {
	Name  string
	Args  []string
	Stdin []byte   // nil = no input
	Env   []string // added to the inherited environment (KEY=value)
	// Quiet keeps stderr back unless the command fails (cosign's notes, image pulls).
	Quiet bool
}

func (c Cmd) String() string { return strings.TrimSpace(c.Name + " " + strings.Join(c.Args, " ")) }

// Runner executes external commands and returns their standard output; tests replace it.
type Runner interface {
	Run(ctx context.Context, c Cmd) ([]byte, error)
}

// Render builds the manifests of a Kubernetes target with the release images.
// The overlay tree is copied to a temporary directory (it may contain local,
// uncommitted secret files for the secretGenerator) and wrapped in a small
// kustomization that pins the images, so the repository stays untouched.
func Render(k8sDir string, t Target, rel Release) ([]byte, error) {
	return RenderWith(k8sDir, t, rel)
}

// Kustomize builds a kustomization directory (built in, no kubectl); replaced in tests.
var Kustomize = kube.Kustomize

// RenderWith is Render with additional components from k8sDir/components (e.g. "gitops").
func RenderWith(k8sDir string, t Target, rel Release, components ...string) ([]byte, error) {
	if !t.IsKubernetes() {
		return nil, fmt.Errorf("target %s has no Kubernetes manifests", t)
	}
	if err := rel.Validate(); err != nil {
		return nil, err
	}
	if rel.Registry == LocalRegistry {
		// A cluster would pull "local/zero7-*" from Docker Hub: unsigned foreign images.
		return nil, fmt.Errorf("--registry %s exists only for the compose target (images built on the host)", LocalRegistry)
	}
	if _, err := os.Stat(filepath.Join(k8sDir, "overlays", string(t), "kustomization.yml")); err != nil {
		return nil, fmt.Errorf("overlay %s: %w", t, err)
	}
	work, err := os.MkdirTemp("", "zero7ctl-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(work)

	tree := filepath.Join(work, "k8s")
	if err := copyTree(k8sDir, tree); err != nil {
		return nil, err
	}
	release := filepath.Join(tree, "release")
	if err := os.Mkdir(release, 0o700); err != nil {
		return nil, err
	}
	for _, c := range components {
		if _, err := os.Stat(filepath.Join(k8sDir, "components", c, "kustomization.yml")); err != nil {
			return nil, fmt.Errorf("component %s: %w", c, err)
		}
	}
	if err := os.WriteFile(filepath.Join(release, "kustomization.yml"), releaseKustomization(t, rel, components...), 0o600); err != nil {
		return nil, err
	}
	out, err := Kustomize(release)
	if err != nil {
		return nil, fmt.Errorf("kustomize %s: %w", t, err)
	}
	if err := checkImages(out, rel); err != nil {
		return nil, err
	}
	return annotateConfig(out)
}

// PartOf is the application label of every zero-7 object; the OpenShift topology view and
// label selectors (kubectl get all -l) group by it.
const PartOf = "app.kubernetes.io/part-of"

// CheckPartOf makes sure every object of zero-7 carries the application label: a resource
// added without it would stay outside the group. Exempt are the namespace (platforms such
// as APPUiO manage its labels themselves) and objects in other namespaces, which belong to
// the platform and are only configured (e.g. the AWS VPC CNI settings in kube-system).
//
// It runs in zero7ctl render (CI), not in deploy or gitops: those also roll out older
// commits (rollback), whose manifests may predate the label.
func CheckPartOf(manifests []byte) error {
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	var missing []string
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) == 0 {
			continue
		}
		meta := mapping(doc.Content[0], "metadata")
		kind := scalar(doc.Content[0], "kind")
		if ns := scalar(meta, "namespace"); kind == "Namespace" || (ns != "" && ns != "zero7") {
			continue
		}
		if scalar(mapping(meta, "labels"), PartOf) != "zero7" {
			missing = append(missing, kind+"/"+scalar(meta, "name"))
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("objects without label %s=zero7 (add it to their metadata): %s",
			PartOf, strings.Join(missing, ", "))
	}
	return nil
}

var imageLine = regexp.MustCompile(`(?m)^\s*(?:-\s+)?image:\s*["']?([^\s"']+)`)

// checkImages makes sure every zero-7 image in the output carries the release,
// so a stray tag in an overlay can never roll out an unintended version.
func checkImages(manifests []byte, rel Release) error {
	for _, m := range imageLine.FindAllSubmatch(manifests, -1) {
		ref := string(m[1])
		name, _, _ := strings.Cut(ref, "@")
		if i := strings.LastIndex(name, ":"); i > strings.LastIndex(name, "/") {
			name = name[:i]
		}
		img := path.Base(name)
		if slices.Contains(Images, img) && ref != rel.Image(img) {
			return fmt.Errorf("rendered image %s, want %s (remove images: from the overlay)", ref, rel.Image(img))
		}
	}
	return nil
}

func releaseKustomization(t Target, rel Release, components ...string) []byte {
	var b bytes.Buffer
	b.WriteString("apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\n")
	fmt.Fprintf(&b, "resources:\n  - ../overlays/%s\n", t)
	if len(components) > 0 {
		b.WriteString("components:\n")
		for _, c := range components {
			fmt.Fprintf(&b, "  - ../components/%s\n", c)
		}
	}
	b.WriteString("images:\n")
	for _, img := range Images {
		fmt.Fprintf(&b, "  - name: %s\n    newName: %s/%s\n    newTag: %q\n", img, rel.Registry, img, rel.Tag)
		if d := rel.Digests[img]; d != "" {
			fmt.Fprintf(&b, "    digest: %s\n", d)
		}
	}
	return b.Bytes()
}

// copyTree copies regular files and directories; symlinks are rejected so a
// link cannot pull files from outside the tree into the rendered secrets.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			return os.MkdirAll(target, 0o700)
		case d.Type()&fs.ModeSymlink != 0:
			return fmt.Errorf("symlink not allowed in manifests: %s", path)
		case !d.Type().IsRegular():
			return nil
		}
		return copyFile(path, target)
	})
}

func copyFile(src, dst string) (err error) {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, out.Close()) }()
	_, err = io.Copy(out, in)
	return err
}

// FindRoot walks up from dir to the repository root (the directory holding kubernetes).
func FindRoot(dir string) (string, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return "", err
	}
	for {
		if st, err := os.Stat(filepath.Join(dir, "kubernetes")); err == nil && st.IsDir() {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("repository root not found (no kubernetes above the current directory); use --root")
		}
		dir = parent
	}
}
