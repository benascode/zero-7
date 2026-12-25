package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/azure"
	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/kube"
)

func TestFillAzureOverlayReplacesEveryPlaceholder(t *testing.T) {
	bundleAvailable = func() bool { return false } // the manifests of this checkout
	t.Cleanup(func() { bundleAvailable = func() bool { return false } })
	dir := t.TempDir()
	if err := writeWorkingCopy(dir); err != nil {
		t.Fatal(err)
	}
	overlay := filepath.Join(dir, azureOverlay)
	oo := &openshiftOptions{domain: "shop.example.ch"}
	if err := oo.hosts(); err != nil {
		t.Fatal(err)
	}
	out := azure.Outputs{ClusterName: "aks", PostgresFQDN: "psql.example.postgres.database.azure.com",
		KeyVaultURI: "https://kv-z7.vault.azure.net/", ESOClientID: "id"}
	if err := fillAzureOverlay(overlay, oo, &azureOptions{name: "Kinder & Co", email: "shop@example.ch"}, out); err != nil {
		t.Fatal(err)
	}
	var all string
	for _, f := range []string{"kustomization.yml", "clustersecretstore.yml"} {
		b, err := os.ReadFile(filepath.Join(overlay, f))
		if err != nil {
			t.Fatal(err)
		}
		all += string(b)
	}
	for _, gone := range []string{"zero-7.ch", "AZURE-"} {
		if strings.Contains(all, gone) {
			t.Errorf("placeholder %s left", gone)
		}
	}
	for _, want := range []string{"www.shop.example.ch", "https://api.shop.example.ch/shop-api", "kasse.shop.example.ch",
		out.PostgresFQDN, "vaultUrl: https://kv-z7.vault.azure.net #", `value: "Kinder \u0026 Co"`, "PAYMENT_DEMO, value: 'true'"} {
		if !strings.Contains(all, want) {
			t.Errorf("overlay lacks %q", want)
		}
	}
	// The filled overlay renders with the real Kustomize (TestMain fakes it), with the values in it.
	old := deploy.Kustomize
	deploy.Kustomize = kube.Kustomize
	t.Cleanup(func() { deploy.Kustomize = old })
	m, err := deploy.Render(filepath.Join(dir, "kubernetes"), deploy.Azure, deploy.Release{Registry: deploy.DefaultRegistry, Tag: "abc"})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	for _, want := range []string{"www.shop.example.ch", out.PostgresFQDN, "https://kv-z7.vault.azure.net"} {
		if !strings.Contains(string(m), want) {
			t.Errorf("rendered manifests lack %q", want)
		}
	}
}

func TestAzureSecretsStayAndFitAzure(t *testing.T) {
	dir := t.TempDir()
	first, err := azureSecrets(dir, "abcde")
	if err != nil {
		t.Fatal(err)
	}
	again, err := azureSecrets(dir, "abcde")
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != len(azureSecretNames)+1 || first["zero7-db-password"] != again["zero7-db-password"] {
		t.Error("secrets missing or replaced on the second run")
	}
	if first["zero7-s3-access-key-id"] != "zero7-abcde" {
		t.Error("access key id")
	}
	admin := first["zero7-db-admin-password"]
	if !strings.ContainsAny(admin, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") || !strings.ContainsAny(admin, "-") || !strings.ContainsAny(admin, "0123456789") {
		t.Error("admin password does not meet Azure's rules")
	}
	for name, v := range first {
		if strings.Contains(name, "nats") && (v[0] < 'A' || v[0] > 'z') {
			t.Errorf("%s starts with %q", name, v[0])
		}
	}
	if err := deploy.CheckEnvFile(filepath.Join(dir, "secrets.env")); err != nil {
		t.Error(err)
	}
}
