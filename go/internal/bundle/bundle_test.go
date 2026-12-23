package bundle

import (
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

func TestInstallReplacesStackFilesOnly(t *testing.T) {
	old := files
	t.Cleanup(func() { files = old })
	m := fstest.MapFS{}
	for _, p := range Paths {
		m[p] = &fstest.MapFile{Data: []byte("new " + p)}
	}
	files = m

	root := t.TempDir()
	compose := filepath.Join(root, "docker-compose")
	if err := os.MkdirAll(filepath.Join(compose, "tls"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{"compose.yml": "old", ".env": "secret", "tls/ca.crt": "ca"} {
		if err := os.WriteFile(filepath.Join(compose, name), []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := Install(root); err != nil {
		t.Fatal(err)
	}
	for _, p := range Paths {
		got, err := os.ReadFile(filepath.Join(root, p))
		if err != nil || string(got) != "new "+p {
			t.Errorf("%s = %q, %v", p, got, err)
		}
	}
	for name, want := range map[string]string{".env": "secret", "tls/ca.crt": "ca"} {
		if got, _ := os.ReadFile(filepath.Join(compose, name)); string(got) != want {
			t.Errorf("%s changed: %q", name, got)
		}
	}
	entries, _ := os.ReadDir(compose)
	for _, e := range entries {
		if e.Name()[0] == '.' && e.Name() != ".env" && e.Name() != ".env.example" {
			t.Errorf("temporary file left: %s", e.Name())
		}
	}
}

func TestWithoutFiles(t *testing.T) {
	old := files
	t.Cleanup(func() { files = old })
	files = nil
	if Available() {
		t.Fatal("available without files")
	}
	if err := Install(t.TempDir()); err == nil {
		t.Fatal("install without files")
	}
}
