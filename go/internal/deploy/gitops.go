package deploy

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v3"
)

// GitOpsComponent is added to the overlay for GitOps releases (kubernetes/components/gitops).
const GitOpsComponent = "gitops"

// DBGitOpsComponent is added as well when the release contains the database of the
// postgres-statefulset component (kubernetes/components/postgres-statefulset-gitops).
const DBGitOpsComponent = "postgres-statefulset-gitops"

// gitopsPhases are the directories of a GitOps release in rollout order, with the same
// ordering zero7ctl deploy applies: an Argo CD sync wave each, and one Flux Kustomization
// each that depends on the one before and waits until its objects are ready (jobs complete).
var gitopsPhases = []string{"10-namespace", "20-platform", "30-db-setup", "40-migrations", "50-apps"}

// GitOps turns rendered manifests into the files of a GitOps release (path -> content):
// one directory per phase, a root kustomization.yml for Argo CD (one Application, sync
// waves) and flux/kustomizations.yml for Flux (one Kustomization per phase). Jobs are
// recreated when their spec changes (each release runs its migrations) and are kept after
// they finished, so the GitOps tool does not recreate them. Secrets are refused: a Git
// repository must not hold them (use External Secrets).
func GitOps(manifests []byte, t Target, rel Release) (map[string][]byte, error) {
	docs := make([][]byte, len(gitopsPhases))
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) == 0 {
			continue
		}
		root := doc.Content[0]
		kind := scalar(root, "kind")
		metadata := mapping(root, "metadata")
		if kind == "" || metadata == nil {
			return nil, errors.New("manifest without kind or metadata")
		}
		if kind == "Secret" {
			return nil, fmt.Errorf("the %s manifests contain Secret %s: a GitOps repository must not hold secrets; "+
				"provide them through External Secrets (kubernetes/components/external-secrets)", t, scalar(metadata, "name"))
		}
		phase := 1
		switch kind {
		case "Namespace":
			phase = 0
		case "PersistentVolumeClaim":
			// A claim without a pod in its own phase stays pending with a WaitForFirstConsumer
			// StorageClass: the db-setup job mounts the backup volume once and binds it.
			phase = 2
		case "Deployment", "HorizontalPodAutoscaler":
			// An autoscaler without its target is degraded: it syncs with the deployment.
			phase = 4
		case "Job":
			switch scalar(mapping(metadata, "labels"), "app.kubernetes.io/component") {
			case "db-setup":
				phase = 2
			case "migration":
				phase = 3
			}
			// Immutable: replaced when the spec changes; kept after it finished.
			setAnnotation(metadata, "argocd.argoproj.io/sync-options", "Force=true,Replace=true")
			setAnnotation(metadata, "kustomize.toolkit.fluxcd.io/force", "Enabled")
			removeKey(mapping(root, "spec"), "ttlSecondsAfterFinished")
		}
		setAnnotation(metadata, "argocd.argoproj.io/sync-wave", strconv.Itoa(phase))
		var out bytes.Buffer
		enc := yaml.NewEncoder(&out)
		enc.SetIndent(2)
		if err := errors.Join(enc.Encode(&doc), enc.Close()); err != nil {
			return nil, err
		}
		docs[phase] = append(append(docs[phase], "---\n"...), out.Bytes()...)
	}
	for i := range docs {
		if len(docs[i]) == 0 {
			return nil, fmt.Errorf("manifests have no objects for phase %s", gitopsPhases[i])
		}
	}

	files := map[string][]byte{}
	var root, flux bytes.Buffer
	root.WriteString("# Argo CD: one Application with this directory as path (sync waves keep the order).\n" +
		"apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n")
	flux.WriteString("# Flux: apply once (kubectl apply -f flux/kustomizations.yml) next to the GitRepository\n" +
		"# zero7-release that points at this branch; each phase waits for the one before.\n")
	for i, dir := range gitopsPhases {
		files[dir+"/manifests.yml"] = docs[i]
		files[dir+"/kustomization.yml"] = []byte("apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n  - manifests.yml\n")
		fmt.Fprintf(&root, "  - %s\n", dir)
		fmt.Fprintf(&flux, "---\napiVersion: kustomize.toolkit.fluxcd.io/v1\nkind: Kustomization\nmetadata:\n"+
			"  name: zero7-%s\n  namespace: flux-system\n  labels:\n    app.kubernetes.io/part-of: zero7\nspec:\n  interval: 10m\n  retryInterval: 1m\n  timeout: 15m\n"+
			"  path: ./%s\n  prune: true\n  wait: true\n  sourceRef:\n    kind: GitRepository\n    name: zero7-release\n",
			dir[3:], dir)
		if i > 0 {
			fmt.Fprintf(&flux, "  dependsOn:\n    - name: zero7-%s\n", gitopsPhases[i-1][3:])
		}
	}
	files["kustomization.yml"] = root.Bytes()
	files["flux/kustomizations.yml"] = flux.Bytes()

	var info strings.Builder
	fmt.Fprintf(&info, "target: %s\nregistry: %s\ntag: %s\n", t, rel.Registry, rel.Tag)
	names := make([]string, 0, len(rel.Digests))
	for n := range rel.Digests {
		names = append(names, n)
	}
	sort.Strings(names)
	if len(names) > 0 {
		info.WriteString("verified digests:\n")
	}
	for _, n := range names {
		fmt.Fprintf(&info, "  %s: %s\n", n, rel.Digests[n])
	}
	files["RELEASE.yml"] = []byte(info.String())
	return files, nil
}

// WriteGitOps writes the release into dir, which must be empty apart from a .git entry
// (a checkout of the release branch whose tracked files were removed).
func WriteGitOps(dir string, files map[string][]byte) error {
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, e := range entries {
		if e.Name() != ".git" {
			return fmt.Errorf("%s is not empty (%s): remove the old release first", dir, e.Name())
		}
	}
	for name, content := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			return err
		}
		if err := os.WriteFile(p, content, 0o600); err != nil {
			return err
		}
	}
	return nil
}

func lookup(m *yaml.Node, key string) (int, *yaml.Node) {
	if m == nil || m.Kind != yaml.MappingNode {
		return -1, nil
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key {
			return i, m.Content[i+1]
		}
	}
	return -1, nil
}

func scalar(m *yaml.Node, key string) string {
	_, v := lookup(m, key)
	if v == nil || v.Kind != yaml.ScalarNode {
		return ""
	}
	return v.Value
}

func mapping(m *yaml.Node, key string) *yaml.Node {
	_, v := lookup(m, key)
	if v == nil || v.Kind != yaml.MappingNode {
		return nil
	}
	return v
}

func removeKey(m *yaml.Node, key string) {
	if i, _ := lookup(m, key); i >= 0 {
		m.Content = append(m.Content[:i], m.Content[i+2:]...)
	}
}

func setAnnotation(metadata *yaml.Node, key, value string) {
	ann := mapping(metadata, "annotations")
	if ann == nil {
		removeKey(metadata, "annotations")
		ann = &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		metadata.Content = append(metadata.Content,
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: "annotations"}, ann)
	}
	val := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: value, Style: yaml.DoubleQuotedStyle}
	if _, v := lookup(ann, key); v != nil {
		*v = *val
		return
	}
	ann.Content = append(ann.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}, val)
}
