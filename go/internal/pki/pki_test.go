package pki

import (
	"crypto/x509"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEnsureServerTLS(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "tls")
	now := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)

	created, err := EnsureServerTLS(dir, []string{"postgres"}, now)
	if err != nil || !created {
		t.Fatalf("first run: created=%v err=%v", created, err)
	}
	st, err := os.Stat(filepath.Join(dir, KeyFile))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("key mode: %v %v", st, err)
	}

	caPEM, _ := os.ReadFile(filepath.Join(dir, CAFile))
	certPEM, _ := os.ReadFile(filepath.Join(dir, CertFile))
	cert, err := parseCert(certPEM)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AppendCertsFromPEM(caPEM)
	if _, err := cert.Verify(x509.VerifyOptions{DNSName: "postgres", Roots: pool, CurrentTime: now}); err != nil {
		t.Errorf("chain does not verify: %v", err)
	}
	if _, err := cert.Verify(x509.VerifyOptions{DNSName: "evil", Roots: pool, CurrentTime: now}); err == nil {
		t.Error("certificate valid for another host")
	}

	if created, err := EnsureServerTLS(dir, []string{"postgres"}, now.Add(24*time.Hour)); err != nil || created {
		t.Errorf("valid certificate replaced: created=%v err=%v", created, err)
	}
	// Within 30 days of expiry it is renewed.
	if created, err := EnsureServerTLS(dir, []string{"postgres"}, now.Add(380*24*time.Hour)); err != nil || !created {
		t.Errorf("expiring certificate not renewed: created=%v err=%v", created, err)
	}
	// Other host name: renewed.
	if created, err := EnsureServerTLS(dir, []string{"db"}, now); err != nil || !created {
		t.Errorf("host change not renewed: created=%v err=%v", created, err)
	}
	// Broken file: renewed.
	if err := os.WriteFile(filepath.Join(dir, CertFile), []byte("garbage"), 0o600); err != nil {
		t.Fatal(err)
	}
	if created, err := EnsureServerTLS(dir, []string{"db"}, now); err != nil || !created {
		t.Errorf("broken certificate not renewed: created=%v err=%v", created, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "ca.key")); !os.IsNotExist(err) {
		t.Error("CA key stored")
	}
}
