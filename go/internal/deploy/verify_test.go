package deploy

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testDigest = "sha256:161d64981a0d4608e26b6e3c4ea0c52f5af5c509b38093e7e85f4ce551c19da2"

// verifyRunner answers cosign verify per image reference.
type verifyRunner struct {
	cmds    []Cmd
	answers map[string]string
	fail    string
}

func (r *verifyRunner) Run(_ context.Context, c Cmd) ([]byte, error) {
	r.cmds = append(r.cmds, c)
	ref := c.Args[len(c.Args)-1]
	if strings.Contains(ref, r.fail) && r.fail != "" {
		return nil, errors.New("exit status 1")
	}
	if a, ok := r.answers[ref]; ok {
		return []byte(a), nil
	}
	return []byte(`[{"critical":{"image":{"docker-manifest-digest":"` + testDigest + `"}}}]`), nil
}

func TestVerifyPinsEveryImageToItsSignedDigest(t *testing.T) {
	r := &verifyRunner{}
	var log bytes.Buffer
	rel, err := Verifier{Run: r, Cosign: "/usr/bin/cosign", Log: &log}.Verify(context.Background(),
		Release{Registry: DefaultRegistry, Tag: "3f2a9c1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(r.cmds) != len(Images) || len(rel.Digests) != len(Images) {
		t.Fatalf("cmds %d digests %d", len(r.cmds), len(rel.Digests))
	}
	c := r.cmds[0]
	args := strings.Join(c.Args, " ")
	if c.Name != "/usr/bin/cosign" || !strings.Contains(args, "verify --key ") ||
		!strings.Contains(args, "--rekor-threshold=0") || !strings.HasSuffix(args, DefaultRegistry+"/zero7-api:3f2a9c1") {
		t.Fatalf("command %s %s", c.Name, args)
	}
	if got := rel.Image("zero7-api"); got != DefaultRegistry+"/zero7-api:3f2a9c1@"+testDigest {
		t.Fatalf("image %s", got)
	}
	// The built-in key was written to a temporary file and removed again.
	if _, err := os.Stat(c.Args[2]); !os.IsNotExist(err) {
		t.Fatalf("temporary key left behind: %v", err)
	}
	env := strings.Join(rel.Env(), " ")
	if !strings.Contains(env, "ZERO7_POS_APP_DIGEST=@"+testDigest) || !strings.Contains(env, "ZERO7_TAG=3f2a9c1") {
		t.Fatalf("env %s", env)
	}
}

// A full commit SHA tag must carry that commit in its signature; other tags cannot.
func TestVerifyChecksTheSignedCommit(t *testing.T) {
	sha := strings.Repeat("ab", 20)
	r := &verifyRunner{}
	if _, err := (Verifier{Run: r, Cosign: "cosign", Log: &bytes.Buffer{}}).Verify(context.Background(),
		Release{Registry: DefaultRegistry, Tag: sha}); err != nil {
		t.Fatal(err)
	}
	if args := strings.Join(r.cmds[0].Args, " "); !strings.Contains(args, "-a commit="+sha+" ") {
		t.Errorf("no commit check: %s", args)
	}
	r = &verifyRunner{}
	if _, err := (Verifier{Run: r, Cosign: "cosign", Log: &bytes.Buffer{}}).Verify(context.Background(),
		Release{Registry: DefaultRegistry, Tag: "v1"}); err != nil {
		t.Fatal(err)
	}
	if args := strings.Join(r.cmds[0].Args, " "); strings.Contains(args, "commit=") {
		t.Errorf("commit check for a non-SHA tag: %s", args)
	}
}

func TestVerifyRefusesUnsignedOrOddImages(t *testing.T) {
	ctx := context.Background()
	rel := Release{Registry: DefaultRegistry, Tag: "v1"}
	for name, r := range map[string]*verifyRunner{
		"unsigned":    {fail: "zero7-pos-app"},
		"no payload":  {answers: map[string]string{DefaultRegistry + "/zero7-shop:v1": `[]`}},
		"bad digest":  {answers: map[string]string{DefaultRegistry + "/zero7-shop:v1": `[{"critical":{"image":{"docker-manifest-digest":"sha256:x"}}}]`}},
		"two digests": {answers: map[string]string{DefaultRegistry + "/zero7-shop:v1": `[{"critical":{"image":{"docker-manifest-digest":"` + testDigest + `"}}},{"critical":{"image":{"docker-manifest-digest":"sha256:` + strings.Repeat("b", 64) + `"}}}]`}},
		"not json":    {answers: map[string]string{DefaultRegistry + "/zero7-shop:v1": `Verification OK`}},
	} {
		if _, err := (Verifier{Run: r, Cosign: "cosign", Log: &bytes.Buffer{}}).Verify(ctx, rel); err == nil {
			t.Errorf("%s: verified", name)
		}
	}
}

func TestVerifyWithDockerMountsKeyAndRegistryLogin(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOCKER_CONFIG", dir)
	key := filepath.Join(dir, "k.pub")
	if err := os.WriteFile(key, cosignPublicKey, 0o600); err != nil {
		t.Fatal(err)
	}
	r := &verifyRunner{}
	if _, err := (Verifier{Run: r, Docker: "docker", KeyFile: key, Log: &bytes.Buffer{}}).Verify(context.Background(),
		Release{Registry: DefaultRegistry, Tag: "v1"}); err != nil {
		t.Fatal(err)
	}
	args := strings.Join(r.cmds[0].Args, " ")
	for _, want := range []string{"run --rm --read-only --tmpfs /tmp", key + ":/cosign.pub:ro", dir + ":/docker:ro", "DOCKER_CONFIG=/docker",
		CosignImage + " verify --key /cosign.pub"} {
		if !strings.Contains(args, want) {
			t.Errorf("missing %q in %s", want, args)
		}
	}
}

func TestVerifyWithDockerLeavesOutKeychainLogins(t *testing.T) {
	for config, mounted := range map[string]bool{
		`{"credsStore":"osxkeychain"}`:          false,
		`{"credHelpers":{"ghcr.io":"desktop"}}`: false,
		`not json`:                              false,
		`{"auths":{"ghcr.io":{"auth":"eDp5"}},"credHelpers":{"gcr.io":"gcloud"}}`: true, // helper of another registry
	} {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(config), 0o600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("DOCKER_CONFIG", dir)
		key := filepath.Join(dir, "k.pub")
		if err := os.WriteFile(key, cosignPublicKey, 0o600); err != nil {
			t.Fatal(err)
		}
		r := &verifyRunner{}
		if _, err := (Verifier{Run: r, Docker: "docker", KeyFile: key, Log: &bytes.Buffer{}}).Verify(context.Background(),
			Release{Registry: DefaultRegistry, Tag: "v1"}); err != nil {
			t.Fatal(err)
		}
		if args := strings.Join(r.cmds[0].Args, " "); strings.Contains(args, "DOCKER_CONFIG") != mounted {
			t.Errorf("%s: mounted %v: %s", config, mounted, args)
		}
	}
}

func TestReleaseOfKeepsTheDigestOfRunningReplicas(t *testing.T) {
	rel, err := releaseOf(DefaultRegistry + "/zero7-pos-app:v1@" + testDigest)
	if err != nil {
		t.Fatal(err)
	}
	if rel.Tag != "v1" || rel.Image("zero7-pos-app") != DefaultRegistry+"/zero7-pos-app:v1@"+testDigest {
		t.Fatalf("%+v", rel)
	}
	if !strings.Contains(string(releaseKustomization(OpenShift, rel)), "digest: "+testDigest) {
		t.Fatal("kustomization without digest")
	}
}

func TestEmbeddedCosignKeyIsAPublicKey(t *testing.T) {
	if !bytes.HasPrefix(cosignPublicKey, []byte("-----BEGIN PUBLIC KEY-----")) {
		t.Fatal("cosign.pub is not a PEM public key")
	}
}

func TestVerifyBlob(t *testing.T) {
	dir := t.TempDir()
	file, sig := filepath.Join(dir, "checksums.txt"), filepath.Join(dir, "checksums.txt.sigstore.json")
	r := &verifyRunner{}
	var log bytes.Buffer
	if err := (Verifier{Run: r, Docker: "docker", Log: &log}).VerifyBlob(context.Background(), file, sig); err != nil {
		t.Fatal(err)
	}
	args := strings.Join(r.cmds[0].Args, " ")
	for _, want := range []string{"run --rm --read-only", file + ":/blob:ro", sig + ":/blob.sigstore.json:ro",
		CosignImage + " verify-blob --key /cosign.pub --bundle /blob.sigstore.json --rekor-threshold=0 --timestamp-threshold=0 /blob"} {
		if !strings.Contains(args, want) {
			t.Errorf("missing %q in %s", want, args)
		}
	}
	if strings.Contains(args, "/docker") {
		t.Errorf("registry login mounted for a file: %s", args)
	}
	r = &verifyRunner{}
	if err := (Verifier{Run: r, Cosign: "/usr/bin/cosign", Log: &log}).VerifyBlob(context.Background(), file, sig); err != nil {
		t.Fatal(err)
	}
	if c := r.cmds[0]; c.Name != "/usr/bin/cosign" || c.Args[0] != "verify-blob" || c.Args[len(c.Args)-1] != file {
		t.Errorf("cosign command %v", c)
	}
	r = &verifyRunner{fail: "/blob"}
	if err := (Verifier{Run: r, Docker: "docker", Log: &log}).VerifyBlob(context.Background(), file, sig); err == nil {
		t.Error("failed verification accepted")
	}
}
