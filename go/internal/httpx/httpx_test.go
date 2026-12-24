package httpx

import (
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTrustOnly(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	defer srv.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw})

	tr := Transport("", false)
	if err := TrustOnly(tr, ca); err != nil {
		t.Fatal(err)
	}
	resp, err := (&http.Client{Transport: tr}).Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()

	if err := TrustOnly(Transport("", false), []byte("no pem")); err == nil {
		t.Error("garbage accepted")
	}
}
