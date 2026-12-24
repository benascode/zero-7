package deploy

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const gitopsInput = `apiVersion: v1
kind: Namespace
metadata: {name: zero7}
---
apiVersion: v1
kind: ConfigMap
metadata: {name: zero7-api, namespace: zero7}
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: zero7-db-backup, namespace: zero7}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: zero7-db-setup
  namespace: zero7
  labels: {app.kubernetes.io/component: db-setup}
spec: {ttlSecondsAfterFinished: 86400, template: {spec: {}}}
---
apiVersion: batch/v1
kind: Job
metadata:
  name: zero7-api-migrate
  namespace: zero7
  labels: {app.kubernetes.io/component: migration}
  annotations: {keep: "yes"}
spec: {ttlSecondsAfterFinished: 86400, template: {spec: {}}}
---
apiVersion: apps/v1
kind: Deployment
metadata: {name: zero7-api, namespace: zero7}
`

func TestGitOpsWritesPhasesInRolloutOrder(t *testing.T) {
	rel := Release{Registry: DefaultRegistry, Tag: "v1", Digests: map[string]string{"zero7-api": testDigest}}
	files, err := GitOps([]byte(gitopsInput), AWS, rel)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{
		"10-namespace/manifests.yml":  {"kind: Namespace", `argocd.argoproj.io/sync-wave: "0"`},
		"20-platform/manifests.yml":   {"kind: ConfigMap", `sync-wave: "1"`},
		"30-db-setup/manifests.yml":   {"zero7-db-setup", "zero7-db-backup", `sync-wave: "2"`, "Force=true,Replace=true", `kustomize.toolkit.fluxcd.io/force: "Enabled"`},
		"40-migrations/manifests.yml": {"zero7-api-migrate", `sync-wave: "3"`, "keep: \"yes\""},
		"50-apps/manifests.yml":       {"kind: Deployment", `sync-wave: "4"`},
		"kustomization.yml":           {"  - 10-namespace\n  - 20-platform\n  - 30-db-setup\n  - 40-migrations\n  - 50-apps\n"},
		"flux/kustomizations.yml":     {"name: zero7-apps", "path: ./50-apps", "dependsOn:\n    - name: zero7-migrations", "wait: true"},
		"RELEASE.yml":                 {"tag: v1", "zero7-api: " + testDigest},
	}
	for name, parts := range want {
		got := string(files[name])
		for _, p := range parts {
			if !strings.Contains(got, p) {
				t.Errorf("%s lacks %q:\n%s", name, p, got)
			}
		}
	}
	for name, content := range files {
		if strings.Contains(string(content), "ttlSecondsAfterFinished") {
			t.Errorf("%s keeps the job TTL (the GitOps tool would recreate finished jobs)", name)
		}
	}
	if strings.Contains(string(files["flux/kustomizations.yml"]), "name: zero7-namespace\n  namespace: flux-system\nspec:\n  interval: 10m\n  retryInterval: 1m\n  timeout: 15m\n  path: ./10-namespace\n  prune: true\n  wait: true\n  sourceRef:\n    kind: GitRepository\n    name: zero7-release\n  dependsOn") {
		t.Error("first phase must not depend on anything")
	}
}

func TestGitOpsRefusesSecretsAndIncompleteManifests(t *testing.T) {
	withSecret := gitopsInput + "---\napiVersion: v1\nkind: Secret\nmetadata: {name: zero7-api-secrets, namespace: zero7}\n"
	if _, err := GitOps([]byte(withSecret), OpenShift, Release{}); err == nil || !strings.Contains(err.Error(), "External Secrets") {
		t.Fatalf("secret accepted: %v", err)
	}
	noMigrations := strings.Replace(gitopsInput, "component: migration", "component: other", 1)
	noMigrations = strings.Replace(noMigrations, "kind: Job\nmetadata:\n  name: zero7-api-migrate", "kind: Job\nmetadata:\n  name: x", 1)
	if _, err := GitOps([]byte(noMigrations), AWS, Release{}); err == nil {
		t.Fatal("release without migrations accepted")
	}
}

func TestWriteGitOpsNeedsAnEmptyCheckout(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, ".git"), 0o700); err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{"a/b.yml": []byte("x")}
	if err := WriteGitOps(dir, files); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "a", "b.yml")); err != nil || string(b) != "x" {
		t.Fatalf("%q %v", b, err)
	}
	if err := WriteGitOps(dir, files); err == nil {
		t.Fatal("wrote over an old release")
	}
}
