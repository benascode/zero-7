// Package httpx builds the HTTP transport shared by the zero7ctl API clients.
package httpx

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"time"
)

// Transport returns a transport that dials connectTo (host:port) for every request when
// set, keeping the public host names for TLS and routing, and skips certificate checks
// when insecure is set (local stacks with their own CA only).
func Transport(connectTo string, insecure bool) *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	if connectTo != "" {
		// Never through a proxy: the proxy (and its credentials) would get the dial target.
		t.Proxy = nil
		d := &net.Dialer{Timeout: 5 * time.Second}
		t.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.DialContext(ctx, network, connectTo)
		}
	}
	if insecure {
		t.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} //nolint:gosec // opt-in flag --insecure
	}
	return t
}

// TrustOnly makes t accept only certificates issued by the CA in caPEM, e.g. the local CA
// Caddy uses for *.localhost hosts.
func TrustOnly(t *http.Transport, caPEM []byte) error {
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(caPEM) {
		return errors.New("no CA certificate in PEM data")
	}
	t.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	return nil
}
