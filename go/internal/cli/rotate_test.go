package cli

import (
	"bufio"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"

	"github.com/benascode/zero-7/go/internal/deploy"
)

// rotationCluster records the rotation steps that reach the cluster.
type rotationCluster struct {
	fakeOpenShift
	calls  *[]string
	failOn string
	ids    *[]string
}

func (c *rotationCluster) step(name string) error {
	*c.calls = append(*c.calls, name)
	if name == c.failOn {
		return errors.New("boom")
	}
	return nil
}
func (c *rotationCluster) CanI(context.Context, string, string, string, string) (bool, error) {
	return true, nil
}
func (c *rotationCluster) Secret(context.Context, string, string) (map[string][]byte, bool, error) {
	return nil, true, nil
}
func (c *rotationCluster) SyncExternalSecrets(_ context.Context, _, _, _ string, want map[string]string, _ time.Duration) error {
	if len(want) != len(azureSecretNames)+1 {
		return errors.New("not every secret")
	}
	return c.step("sync")
}
func (c *rotationCluster) RestartStatefulSets(_ context.Context, _, _, id string) error {
	*c.ids = append(*c.ids, id)
	return c.step("statefulsets")
}
func (c *rotationCluster) RestartDeployments(context.Context, string, string, string) error {
	return c.step("deployments")
}

// rotationFolder is a working folder of azure setup with setup.env and secrets.env.
func rotationFolder(t *testing.T) (dir, overlay string) {
	dir = t.TempDir()
	overlay = filepath.Join(dir, azureOverlay)
	if err := os.MkdirAll(overlay, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := writeSetupEnv(overlay, map[string]string{"SUBSCRIPTION": "sub", "RESOURCE_GROUP": "rg",
		"DOMAIN": "shop.example.ch", "SUFFIX": "abcde", "SETUP_ID": "id"}); err != nil {
		t.Fatal(err)
	}
	if _, err := azureSecrets(overlay, "abcde"); err != nil {
		t.Fatal(err)
	}
	return dir, overlay
}

func fakeRotation(t *testing.T, calls *[]string, failOn string) *[]string {
	t.Helper()
	ids := &[]string{}
	k := &rotationCluster{calls: calls, failOn: failOn, ids: ids}
	step := func(name string) error { return k.step(name) }
	oldCluster, oldCred, oldVault, oldSignIn, oldRotate, oldDB := azureCluster, azureCredential, rotateVault, superadminSignIn, superadminRotate, dbSetup
	t.Cleanup(func() {
		azureCluster, azureCredential, rotateVault, superadminSignIn, superadminRotate, dbSetup = oldCluster, oldCred, oldVault, oldSignIn, oldRotate, oldDB
	})
	azureCluster = func(context.Context, azcore.TokenCredential, string, string) (cluster, error) { return k, nil }
	azureCredential = func(string, io.Writer) (azcore.TokenCredential, error) { return nil, nil }
	rotateVault = func(context.Context, azcore.TokenCredential, string, string, string, string, map[string]string, string, time.Time, io.Writer) error {
		return step("vault")
	}
	superadminSignIn = func(context.Context, string, string) error { return nil }
	superadminRotate = func(context.Context, string, string, string, io.Writer) error { return step("superadmin") }
	dbSetup = func(context.Context, cluster, string, time.Duration) error { return step("db-setup") }
	return ids
}

func TestAzureRotateRunsInOrderAndResumes(t *testing.T) {
	dir, overlay := rotationFolder(t)
	before, _ := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
	var calls []string
	fakeRotation(t, &calls, "statefulsets")
	ro := &rotateOptions{dir: dir, yes: true}
	in := bufio.NewReader(strings.NewReader(""))
	err := runAzureRotate(context.Background(), ro, in, false, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "statefulsets") {
		t.Fatalf("first run: %v", err)
	}
	if want := []string{"vault", "sync", "db-setup", "statefulsets"}; !slices.Equal(calls, want) {
		t.Fatalf("steps %v, want %v", calls, want)
	}
	// Meanwhile setup refuses and azure password gives the old password that still works.
	if err := noPendingRotation(overlay); err == nil {
		t.Error("setup during a rotation")
	}
	if pw, ok := rotationSuperadminPassword(overlay); !ok || pw != before["SUPERADMIN_PASSWORD"] {
		t.Error("the old superadmin password during the rotation")
	}
	rotated, _ := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
	if rotated["POS_DB_PASSWORD"] == before["POS_DB_PASSWORD"] {
		t.Error("no new values")
	}

	calls = nil
	fakeRotation(t, &calls, "")
	if err := runAzureRotate(context.Background(), ro, in, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	if want := []string{"statefulsets", "deployments", "superadmin"}; !slices.Equal(calls, want) {
		t.Fatalf("resumed steps %v, want %v", calls, want)
	}
	after, _ := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
	if after["POS_DB_PASSWORD"] != rotated["POS_DB_PASSWORD"] {
		t.Error("the resumed rotation changed the values again")
	}
	for _, f := range []string{rotationState, previousSecrets, nextSecrets} {
		if _, err := os.Stat(filepath.Join(overlay, f)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s left behind", f)
		}
	}
	saved, _ := deploy.ReadEnv(filepath.Join(overlay, "setup.env"))
	if saved["SECRETS_DUE"] == "" || saved["SUFFIX"] != "abcde" {
		t.Errorf("setup.env after the rotation: %v", saved)
	}
	if err := noPendingRotation(overlay); err != nil {
		t.Error(err)
	}
}

func TestStartRotationResumesAtEveryPoint(t *testing.T) {
	now := time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)
	_, overlay := rotationFolder(t)
	path := filepath.Join(overlay, "secrets.env")
	old, _ := deploy.ReadEnv(path)
	r, fresh, err := startRotation(overlay, now)
	if err != nil || !fresh {
		t.Fatal(fresh, err)
	}
	next, _ := deploy.ReadEnv(path)
	// Stopped after the first rename: secrets.env is gone, .previous and .next are there.
	if err := os.Rename(path, filepath.Join(overlay, nextSecrets)); err != nil {
		t.Fatal(err)
	}
	r2, fresh, err := startRotation(overlay, now.Add(time.Hour))
	if err != nil || fresh || !r2.due.Equal(r.due) {
		t.Fatalf("resume: fresh %v due %v err %v", fresh, r2.due, err)
	}
	got, _ := deploy.ReadEnv(path)
	prev, _ := deploy.ReadEnv(filepath.Join(overlay, previousSecrets))
	if got["NATS_POS_PASSWORD"] != next["NATS_POS_PASSWORD"] || prev["NATS_POS_PASSWORD"] != old["NATS_POS_PASSWORD"] {
		t.Error("the resumed rotation mixed up the values")
	}
}

func TestStartRotationReplacesAnUnusedNewFile(t *testing.T) {
	_, overlay := rotationFolder(t)
	// A run that stopped before it wrote rotation.env left a new file only.
	if err := deploy.WriteEnv(filepath.Join(overlay, nextSecrets), []byte("DB_PASSWORD=x\n")); err != nil {
		t.Fatal(err)
	}
	if _, fresh, err := startRotation(overlay, time.Now()); err != nil || !fresh {
		t.Fatal(fresh, err)
	}
	if _, err := secretsByName(filepath.Join(overlay, "secrets.env"), "abcde"); err != nil {
		t.Error(err)
	}
}

func TestSecretsDue(t *testing.T) {
	now := time.Date(2026, 12, 25, 10, 30, 0, 0, time.UTC)
	if got := secretsDue(nil, now); !got.Equal(time.Date(2027, 12, 25, 10, 0, 0, 0, time.UTC)) {
		t.Error(got)
	}
	if got := secretsDue(map[string]string{"SECRETS_DUE": "1830211200"}, now); got.Unix() != 1830211200 {
		t.Error(got)
	}
}

func TestAzureRotateNewIDEachTimeAndCleanupOnly(t *testing.T) {
	dir, overlay := rotationFolder(t)
	ro := &rotateOptions{dir: dir, yes: true}
	in := bufio.NewReader(strings.NewReader(""))
	var calls []string
	var ids []string
	for range 2 {
		got := fakeRotation(t, &calls, "")
		if err := runAzureRotate(context.Background(), ro, in, false, io.Discard); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, *got...)
	}
	if len(ids) != 2 || ids[0] == ids[1] {
		t.Errorf("two rotations restart with the ids %v", ids)
	}
	// Stopped after the last step while cleaning up: the next run only cleans up.
	r := &rotation{overlay: overlay, id: "x", due: time.Now(), done: "superadmin"}
	if err := r.save(); err != nil {
		t.Fatal(err)
	}
	calls = nil
	fakeRotation(t, &calls, "")
	if err := runAzureRotate(context.Background(), ro, in, false, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 0 {
		t.Errorf("cleanup ran steps %v", calls)
	}
	if err := noPendingRotation(overlay); err != nil {
		t.Error(err)
	}
	if _, err := secretsByName(filepath.Join(overlay, "secrets.env"), "abcde"); err != nil {
		t.Error(err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if !strings.Contains(string(b), "*.env.previous") {
		t.Error("the working folder does not ignore secrets.env.previous")
	}
}

func TestEnsureGitignoreKeepsOwnRules(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("own/\n*.env"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ensureGitignore(dir); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, ".gitignore"))
	if s := string(b); !strings.HasPrefix(s, "own/\n*.env\n") || strings.Count(s, "*.env\n") != 1 || !strings.Contains(s, "*.env.next\n") {
		t.Errorf(".gitignore:\n%s", s)
	}
}
