package cli

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/benascode/zero-7/go/internal/deploy"
)

func testCA(t *testing.T) []byte {
	t.Helper()
	return testCert(t, true)
}

func testCert(t *testing.T, isCA bool) []byte {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Caddy Local Authority"},
		NotBefore: time.Now(), NotAfter: time.Now().Add(time.Hour), IsCA: isCA, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
}

// caRunner answers the cat of caddy's CA and records the other commands.
type caRunner struct {
	ca    []byte
	calls []deploy.Cmd
}

func (r *caRunner) Run(_ context.Context, c deploy.Cmd) ([]byte, error) {
	r.calls = append(r.calls, c)
	if slices.Contains(c.Args, caddyCA) {
		return r.ca, nil
	}
	return nil, nil
}

func TestTrustAddsTheLocalCAForTheUser(t *testing.T) {
	home := fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	rec := &caRunner{ca: testCA(t)}
	runner = func(io.Writer) deploy.Runner { return rec }
	stubTrust(t)

	for goos, want := range map[string][]string{
		"windows": {"certutil", "-user", "-addstore", "Root"},
		"darwin":  {"security", "add-trusted-cert", "-r", "trustRoot"},
	} {
		trustGOOS = goos
		rec.calls = nil
		out, errOut, code := run(t, "compose", "trust")
		if code != 0 {
			t.Fatalf("%s: exit %d: %s", goos, code, errOut)
		}
		last := rec.calls[len(rec.calls)-1]
		if got := append([]string{last.Name}, last.Args...); !slices.Equal(got[:len(want)], want) {
			t.Errorf("%s: %v", goos, got)
		}
		if !strings.Contains(out, "trusted") {
			t.Errorf("%s: %s", goos, out)
		}
	}
	path := filepath.Join(home, "docker-compose", caFile)
	if got, _ := os.ReadFile(path); string(got) != string(rec.ca) {
		t.Fatalf("CA file %q", got)
	}
	_, sum, _ := parseCA(rec.ca)
	trustGOOS = "darwin"
	rec.calls = nil
	if _, errOut, code := run(t, "compose", "trust", "--remove"); code != 0 {
		t.Fatal(errOut)
	}
	if len(rec.calls) != 1 || !slices.Equal(rec.calls[0].Args, []string{"delete-certificate", "-Z", sum, "-t", loginKeychain()}) {
		t.Errorf("remove %v", rec.calls)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("CA file left")
	}

	// Linux: the browsers keep their own list; nothing is changed on the system.
	trustGOOS = "linux"
	rec.calls = nil
	out, _, code := run(t, "compose", "trust")
	if code != 0 || !strings.Contains(out, "certificate settings of your browser") || !strings.Contains(out, sum) {
		t.Fatalf("exit %d: %s %v", code, out, rec.calls)
	}
	for _, c := range rec.calls {
		if c.Name != "docker" {
			t.Errorf("changed the system: %v", c)
		}
	}
	// The file stays until the authority is gone in the browser.
	out, _, code = run(t, "compose", "trust", "--remove")
	if _, err := os.Stat(path); code != 0 || err != nil || !strings.Contains(out, "then delete") {
		t.Fatalf("exit %d: %s (%v)", code, out, err)
	}

	// Caddy made a new CA: on Linux the note to remove the old one, then the new file.
	rec.ca = testCA(t)
	out, errOut, code := run(t, "compose", "trust")
	if code != 0 || !strings.Contains(out, "replacing the old one") || !strings.Contains(out, "remove the authority with SHA-1 "+sum) {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	if got, _ := os.ReadFile(path); string(got) != string(rec.ca) {
		t.Error("new CA not written")
	}
}

func stubTrust(t *testing.T) {
	t.Helper()
	oldOS, oldServed := trustGOOS, servedBy
	t.Cleanup(func() { trustGOOS, servedBy = oldOS, oldServed })
	servedBy = func(context.Context, string, []byte) error { return nil }
}

func TestTrustRefusesWhatIsNotTheStacksCA(t *testing.T) {
	home := fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	stubTrust(t)
	trustGOOS = "windows"
	rec := &caRunner{}
	runner = func(io.Writer) deploy.Runner { return rec }
	for name, ca := range map[string][]byte{
		"no PEM":     []byte("not a certificate"),
		"no CA":      testCert(t, false),
		"two blocks": append(testCA(t), testCA(t)...),
	} {
		rec.ca = ca
		if _, _, code := run(t, "compose", "trust"); code == 0 {
			t.Errorf("%s accepted", name)
		}
	}
	// Not served by the stack on this computer.
	rec.ca = testCA(t)
	servedBy = func(context.Context, string, []byte) error { return errors.New("x509: unknown authority") }
	if _, errOut, code := run(t, "compose", "trust"); code == 0 || !strings.Contains(errOut, "does not serve") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	servedBy = func(context.Context, string, []byte) error { return nil }
	// A link in place of the file is not followed.
	path := filepath.Join(home, "docker-compose", caFile)
	if err := os.Symlink(filepath.Join(home, "elsewhere"), path); err != nil {
		t.Skip("symlinks unsupported:", err)
	}
	if _, errOut, code := run(t, "compose", "trust"); code == 0 || !strings.Contains(errOut, "not a regular file") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	for _, c := range rec.calls {
		if c.Name == "certutil" {
			t.Errorf("trusted: %v", c)
		}
	}
}

// A new stack (new caddy volume) has a new CA: trust replaces its old one.
func TestTrustReplacesTheOldCAOfTheStack(t *testing.T) {
	home := fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	stubTrust(t)
	trustGOOS = "darwin"
	rec := &caRunner{ca: testCA(t)}
	runner = func(io.Writer) deploy.Runner { return rec }
	if _, errOut, code := run(t, "compose", "trust"); code != 0 {
		t.Fatal(errOut)
	}
	_, oldSum, _ := parseCA(rec.ca)
	rec.ca, rec.calls = testCA(t), nil
	out, errOut, code := run(t, "compose", "trust")
	if code != 0 || !strings.Contains(out, "replacing the old one") {
		t.Fatalf("exit %d: %s %s", code, out, errOut)
	}
	var steps []string
	for _, c := range rec.calls {
		if c.Name == "security" {
			steps = append(steps, c.Args[0])
			if c.Args[0] == "delete-certificate" && !slices.Contains(c.Args, oldSum) {
				t.Errorf("removed another certificate: %v", c.Args)
			}
		}
	}
	if !slices.Equal(steps, []string{"delete-certificate", "add-trusted-cert"}) {
		t.Errorf("keychain steps %v", steps)
	}
	if got, _ := os.ReadFile(filepath.Join(home, "docker-compose", caFile)); string(got) != string(rec.ca) {
		t.Error("CA file not replaced")
	}
}

func TestTrustRefusesARealDomain(t *testing.T) {
	fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y", "--domain", "shop.example.ch", "--email", "shop@shop.example.ch"); code != 0 {
		t.Fatal(errOut)
	}
	runner = func(io.Writer) deploy.Runner { return &caRunner{ca: testCA(t)} }
	stubTrust(t)
	if _, errOut, code := run(t, "compose", "trust"); code == 0 || !strings.Contains(errOut, "Let's Encrypt") {
		t.Fatalf("exit %d: %s", code, errOut)
	}
}
