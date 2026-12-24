package cli

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
)

type recorder struct{ calls []deploy.Cmd }

func (r *recorder) Run(_ context.Context, c deploy.Cmd) ([]byte, error) {
	r.calls = append(r.calls, c)
	if len(c.Args) > 0 && c.Args[0] == "kustomize" {
		return []byte("kind: Namespace\nmetadata: {name: zero7, labels: {app.kubernetes.io/part-of: zero7}}\n---\nkind: Deployment\nmetadata: {name: a, labels: {app.kubernetes.io/part-of: zero7}}\n"), nil
	}
	if slices.Contains(c.Args, "verify") {
		return []byte(`[{"critical":{"image":{"docker-manifest-digest":"sha256:` + strings.Repeat("a", 64) + `"}}}]`), nil
	}
	return nil, nil
}

func fakeRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for _, o := range []string{"aws", "openshift"} {
		p := filepath.Join(root, "kubernetes", "overlays", o)
		if err := os.MkdirAll(p, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(p, "kustomization.yml"), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func run(t *testing.T, args ...string) (string, string, int) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := runArgs(context.Background(), &out, &errOut, args)
	return out.String(), errOut.String(), code
}

func TestDeployKubernetesDryRun(t *testing.T) {
	root := fakeRepo(t)
	rec := &recorder{}
	old := runner
	runner = func(io.Writer) deploy.Runner { return rec }
	t.Cleanup(func() { runner = old })

	out, errOut, code := run(t, "deploy", "openshift", "--tag", "abc123", "--root", root, "--kubectl", "oc",
		"--cosign", "cosign", "--dry-run")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	// Read-only steps only: the signature checks (one per image), then the render.
	if len(rec.calls) != len(deploy.Images)+1 || rec.calls[0].Name != "cosign" || rec.calls[len(deploy.Images)].Args[0] != "kustomize" {
		t.Errorf("dry run executed more than signature checks and the render: %v", rec.calls)
	}
	if args := strings.Join(rec.calls[len(deploy.Images)].Args, " "); !strings.Contains(args, "kustomize") {
		t.Errorf("render: %s", args)
	}
	for _, w := range []string{"-> signature ok: ghcr.io/benascode/zero-7/zero7-api:abc123@sha256:", "-> oc apply", "rollout status", "done: openshift @ abc123"} {
		if !strings.Contains(out, w) {
			t.Errorf("output lacks %q:\n%s", w, out)
		}
	}
}

func TestDeploySkipsSignaturesOnlyWhenAsked(t *testing.T) {
	root := fakeRepo(t)
	rec := &recorder{}
	old := runner
	runner = func(io.Writer) deploy.Runner { return rec }
	t.Cleanup(func() { runner = old })
	rec.calls = nil
	out, errOut, code := run(t, "deploy", "openshift", "--tag", "abc123", "--root", root, "--dry-run", "--skip-signature-check")
	if code != 0 || !strings.Contains(out, "image signatures not checked") || len(rec.calls) != 1 {
		t.Errorf("skip: exit %d %s calls %v", code, errOut, rec.calls)
	}
	// Local images exist only on the compose host; a cluster would pull them from Docker Hub.
	rec.calls = nil
	_, errOut, code = run(t, "deploy", "openshift", "--tag", "abc123", "--root", root, "--dry-run", "--registry", "local")
	if code == 0 || !strings.Contains(errOut, "only for the compose target") || len(rec.calls) != 0 {
		t.Errorf("local on a cluster: exit %d %s calls %v", code, errOut, rec.calls)
	}
}

func TestDeployRejectsBadInput(t *testing.T) {
	root := fakeRepo(t)
	for _, args := range [][]string{
		{"deploy", "heroku", "--tag", "abc", "--root", root},
		{"deploy", "aws", "--root", root},
		{"deploy", "aws", "--tag", "latest", "--root", root},
		{"secret", "--bytes", "8"},
	} {
		if _, _, code := run(t, args...); code == 0 {
			t.Errorf("%v: want failure", args)
		}
	}
}

func TestSecret(t *testing.T) {
	out, _, code := run(t, "secret")
	if code != 0 {
		t.Fatal(code)
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(out))
	if err != nil || len(b) != 48 {
		t.Errorf("secret = %q (%d bytes, %v)", out, len(b), err)
	}
}

// nats-server reads an environment value starting with a digit or "-" as a number.
func TestSecretStartsWithLetter(t *testing.T) {
	for range 200 {
		out, _, code := run(t, "secret", "--bytes", "32")
		if code != 0 {
			t.Fatal(code)
		}
		if c := out[0]; (c < 'A' || c > 'Z') && (c < 'a' || c > 'z') {
			t.Fatalf("secret %q does not start with a letter", out[:1])
		}
	}
}

func TestComposeCerts(t *testing.T) {
	root := fakeRepo(t)
	out, errOut, code := run(t, "compose", "certs", "--root", root)
	if code != 0 || !strings.Contains(out, "written") {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	out, _, _ = run(t, "compose", "certs", "--root", root)
	if !strings.Contains(out, "still valid") {
		t.Errorf("second run: %s", out)
	}
	out, _, _ = run(t, "compose", "certs", "--root", root, "--force")
	if !strings.Contains(out, "written") {
		t.Errorf("--force: %s", out)
	}
}

func TestComposeAutoscaleOnce(t *testing.T) {
	root := fakeRepo(t)
	dir := filepath.Join(root, "docker-compose")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	rec := &recorder{}
	old := runner
	runner = func(io.Writer) deploy.Runner { return rec }
	t.Cleanup(func() { runner = old })

	var out, errb bytes.Buffer
	if code := runArgs(context.Background(), &out, &errb, []string{"--root", root, "compose", "autoscale", "--once", "--max", "api=6"}); code != 0 {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
	if len(rec.calls) != 1 || rec.calls[0].Args[0] != "ps" {
		t.Errorf("calls = %v", rec.calls)
	}
	for _, bad := range [][]string{{"--max", "redis=2"}, {"--max", "api=0"}, {"--target-cpu", "5"}, {"--interval", "1s"}} {
		args := append([]string{"--root", root, "compose", "autoscale", "--once"}, bad...)
		if code := runArgs(context.Background(), io.Discard, io.Discard, args); code == 0 {
			t.Errorf("%v accepted", bad)
		}
	}
}

func TestLoadtestFlags(t *testing.T) {
	var errb bytes.Buffer
	if code := runArgs(context.Background(), io.Discard, &errb, []string{"loadtest", "--shop-url", "https://www.example.ch"}); code == 0 ||
		!strings.Contains(errb.String(), "api-url") {
		t.Errorf("missing --api-url accepted: %s", errb.String())
	}
	errb.Reset()
	if code := runArgs(context.Background(), io.Discard, &errb, []string{"loadtest", "--shop-url", "https://www.example.ch",
		"--api-url", "https://api.example.ch", "--rate", "0"}); code == 0 || !strings.Contains(errb.String(), "--rate") {
		t.Errorf("rate 0 accepted: %s", errb.String())
	}
}

// runArgs runs the CLI with args and no input, and returns the process exit code.
func runArgs(ctx context.Context, stdout, stderr io.Writer, args []string) int {
	return execute(ctx, bufio.NewReader(strings.NewReader("")), false, stdout, stderr, args)
}
