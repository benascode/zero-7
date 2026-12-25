package cli

import (
	"bytes"
	"context"
	"crypto/sha1" //nolint:gosec // G505: keychain and certificate store name certificates by their SHA-1 thumbprint
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/httpx"
)

// caFile is where trust keeps the local CA of Caddy it trusted, next to the settings of the stack.
const caFile = "caddy-local-root.crt"

// trustGOOS is runtime.GOOS; tests set another system.
var trustGOOS = runtime.GOOS

// servedBy checks that the stack on this computer presents certificates of caPEM for host;
// replaced in tests.
var servedBy = func(ctx context.Context, host string, caPEM []byte) error {
	t := httpx.Transport("127.0.0.1:443", false)
	if err := httpx.TrustOnly(t, caPEM); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, "https://"+host+"/", nil)
	if err != nil {
		return err
	}
	client := &http.Client{Transport: t, Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func newTrustCmd(o *options, stdout, stderr io.Writer) *cobra.Command {
	var remove bool
	c := &cobra.Command{
		Use:   "trust",
		Short: "Let this computer's browsers trust the local certificates of a localhost stack",
		Long: "Caddy issues the certificates of *.localhost with its own CA. trust copies that CA out of the\n" +
			"running stack, checks that the stack serves certificates of it, and adds it to the certificates\n" +
			"of the signed-in user (macOS: login keychain, Windows: user store; the system asks to confirm).\n" +
			"A trusted root CA is trusted for every site: its key stays in the caddy volume of this stack.\n" +
			"On Linux it writes the file for the browser's own certificate settings. --remove takes the\n" +
			"trust back. Not needed for a real domain (Let's Encrypt).",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			path := filepath.Join(s.Dir, caFile)
			if remove {
				return untrust(c.Context(), s, path, stdout)
			}
			return trust(c.Context(), o, s, path, stdout)
		},
	}
	c.Flags().BoolVar(&remove, "remove", false, "take the trust back")
	return c
}

func trust(ctx context.Context, o *options, s deploy.ComposeStack, path string, stdout io.Writer) error {
	env, err := settings(s)
	if err != nil {
		return err
	}
	if !deploy.IsLocalStack(s.EnvPath()) {
		return errors.New("only for a stack on localhost: a real domain gets its certificates from Let's Encrypt")
	}
	if err := checkOwnStack(ctx, s, o.docker); err != nil {
		return err
	}
	raw, err := readCaddyCA(ctx, s, env)
	if err != nil {
		return err
	}
	ca, sum, err := parseCA(raw)
	if err != nil {
		return err
	}
	if err := servedBy(ctx, env["API_HOST"], ca); err != nil {
		return fmt.Errorf("the stack on this computer does not serve certificates of its CA: %w", err)
	}
	old, err := trustedCA(path)
	switch {
	case err == nil && old != sum:
		// A new caddy volume (teardown, new stack) brings a new CA: the old one of this stack
		// goes, so no unused root CA stays trusted.
		fmt.Fprintf(stdout, "-> the stack has a new local CA: replacing the old one (SHA-1 %s)\n", old)
		if err := untrust(ctx, s, path, stdout); err != nil {
			return err
		}
	case err != nil && !errors.Is(err, os.ErrNotExist):
		return err
	}
	if err := writeFileAtomic(path, ca); err != nil {
		return err
	}
	cmd, ok := trustCmd(path)
	if !ok {
		fmt.Fprintf(stdout, "import %s (SHA-1 %s) as an authority in the certificate settings of your browser\n", path, sum)
		return nil
	}
	if _, err := s.Run.Run(ctx, cmd); err != nil {
		return fmt.Errorf("trust %s: %w", path, err)
	}
	fmt.Fprintln(stdout, "local CA trusted: restart the browser, then zero7ctl compose open")
	if trustGOOS == "darwin" || trustGOOS == "windows" {
		// Chrome reads the system store only with this switch on (on by default, but often off).
		fmt.Fprintln(stdout, "Chrome still warns? Open chrome://certificate-manager/localcerts, turn on \"Use imported\n"+
			"local certificates from your operating system\", then chrome://restart. Else import "+path+"\n"+
			"under chrome://certificate-manager/localcerts/usercerts (Trusted certificates).")
	}
	return nil
}

func untrust(ctx context.Context, s deploy.ComposeStack, path string, stdout io.Writer) error {
	sum, err := trustedCA(path)
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("%s not found: zero7ctl trusted no local CA of this stack", path)
	}
	if err != nil {
		return err
	}
	cmd, ok := untrustCmd(sum)
	if !ok {
		// The browser keeps its own list: the file stays until the authority is gone there.
		fmt.Fprintf(stdout, "remove the authority with SHA-1 %s in the certificate settings of your browser, then delete %s\n",
			sum, path)
		return nil
	}
	if _, err := s.Run.Run(ctx, cmd); err != nil {
		return fmt.Errorf("remove the trust: %w", err)
	}
	if err := os.Remove(path); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "local CA no longer trusted")
	return nil
}

// trustedCA is the thumbprint of the CA trust wrote to path.
func trustedCA(path string) (string, error) {
	st, err := os.Lstat(path)
	if err != nil {
		return "", err
	}
	if !st.Mode().IsRegular() {
		return "", fmt.Errorf("%s is not a regular file", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	_, sum, err := parseCA(data)
	return sum, err
}

// parseCA accepts exactly one self-signed CA certificate and returns it as PEM with its
// SHA-1 thumbprint, as keychain and certificate store name it.
func parseCA(data []byte) ([]byte, string, error) {
	block, rest := pem.Decode(data)
	if block == nil || block.Type != "CERTIFICATE" || len(bytes.TrimSpace(rest)) > 0 {
		return nil, "", errors.New("the local CA of caddy is not exactly one PEM certificate")
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return nil, "", fmt.Errorf("the local CA of caddy: %w", err)
	}
	if !cert.IsCA || cert.CheckSignatureFrom(cert) != nil {
		return nil, "", errors.New("the local CA of caddy is not a self-signed CA certificate")
	}
	sum := sha1.Sum(cert.Raw) //nolint:gosec // G401: identifies the certificate, no security decision
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw}),
		strings.ToUpper(hex.EncodeToString(sum[:])), nil
}

// writeFileAtomic replaces path by a new file (never writes through a link at path).
func writeFileAtomic(path string, data []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".new-*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, werr := tmp.Write(data)
	if err := errors.Join(werr, tmp.Chmod(0o644), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

// trustCmd adds the CA for the signed-in user only; false where the browsers keep their own list.
func trustCmd(path string) (deploy.Cmd, bool) {
	switch trustGOOS {
	case "darwin":
		return deploy.Cmd{Name: "security", Args: []string{"add-trusted-cert", "-r", "trustRoot", "-k",
			loginKeychain(), path}}, true
	case "windows":
		return deploy.Cmd{Name: "certutil", Args: []string{"-user", "-addstore", "Root", path}}, true
	}
	return deploy.Cmd{}, false
}

// untrustCmd removes the certificate and, on macOS, its trust settings (-t).
func untrustCmd(sum string) (deploy.Cmd, bool) {
	switch trustGOOS {
	case "darwin":
		return deploy.Cmd{Name: "security", Args: []string{"delete-certificate", "-Z", sum, "-t", loginKeychain()}}, true
	case "windows":
		return deploy.Cmd{Name: "certutil", Args: []string{"-user", "-delstore", "Root", sum}}, true
	}
	return deploy.Cmd{}, false
}

func loginKeychain() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Library", "Keychains", "login.keychain-db")
}
