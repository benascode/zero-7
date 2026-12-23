package deploy

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

const envTemplate = "# comment\nZERO7_TAG=\nSHOP_HOST=www.example.ch\nSTORE_LEGAL_NAME=\nDB_PASSWORD=\n"

func TestFillReadAndSetEnv(t *testing.T) {
	out, err := FillEnv([]byte(envTemplate), map[string]string{
		"SHOP_HOST": "www.localhost", "STORE_LEGAL_NAME": "Kinder & Co. #1", "DB_PASSWORD": "abc-DEF_1",
	})
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	for _, want := range []string{"# comment\n", "SHOP_HOST=www.localhost\n", "STORE_LEGAL_NAME='Kinder & Co. #1'\n", "DB_PASSWORD=abc-DEF_1\n", "ZERO7_TAG=\n"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q in\n%s", want, s)
		}
	}
	path := filepath.Join(t.TempDir(), "docker-compose", ".env")
	if err := WriteEnv(path, out); err != nil {
		t.Fatal(err)
	}
	if err := WriteEnv(path, out); err == nil {
		t.Fatal("WriteEnv replaced an existing file")
	}
	if err := CheckEnvFile(path); err != nil {
		t.Fatal(err)
	}
	if err := SetEnvValue(path, "ZERO7_TAG", "0123"); err != nil {
		t.Fatal(err)
	}
	if err := SetEnvValue(path, "NEW_KEY", "x y"); err != nil {
		t.Fatal(err)
	}
	if st, _ := os.Stat(path); runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode())
	}
	env, err := ReadEnv(path)
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"ZERO7_TAG": "0123", "STORE_LEGAL_NAME": "Kinder & Co. #1", "NEW_KEY": "x y", "SHOP_HOST": "www.localhost"} {
		if env[k] != want {
			t.Errorf("%s = %q, want %q", k, env[k], want)
		}
	}
}

func TestFillEnvRejects(t *testing.T) {
	if _, err := FillEnv([]byte(envTemplate), map[string]string{"UNKNOWN": "x"}); err == nil {
		t.Error("unknown key accepted")
	}
	if _, err := FillEnv([]byte(envTemplate), map[string]string{"STORE_LEGAL_NAME": "it's"}); err == nil {
		t.Error("quote accepted")
	}
}

func TestGeneratedSecretsAreInTheExample(t *testing.T) {
	tmpl, err := os.ReadFile(filepath.Join("..", "..", "..", "docker-compose", ".env.example"))
	if err != nil {
		t.Fatal(err)
	}
	values := map[string]string{}
	for _, k := range GeneratedSecrets {
		s, err := Secret(48)
		if err != nil {
			t.Fatal(err)
		}
		values[k] = s
	}
	if _, err := FillEnv(tmpl, values); err != nil {
		t.Fatal(err)
	}
}

func TestLocalhostStackListensOnLoopbackOnly(t *testing.T) {
	dir := t.TempDir()
	env := filepath.Join(dir, ".env")
	for hosts, want := range map[string]bool{
		"SHOP_HOST=www.localhost\nAPI_HOST=api.localhost\nPOS_HOST=kasse.localhost\n":    true,
		"SHOP_HOST=www.example.ch\nAPI_HOST=api.localhost\nPOS_HOST=kasse.localhost\n":   false,
		"SHOP_HOST=www.example.ch\nAPI_HOST=api.example.ch\nPOS_HOST=kasse.example.ch\n": false,
	} {
		if err := os.WriteFile(env, []byte(hosts), 0o600); err != nil {
			t.Fatal(err)
		}
		got := strings.Contains(strings.Join(composeBase(dir, env), " "), "-f "+filepath.Join(dir, LocalhostOverride))
		if got != want {
			t.Errorf("%q: override %v, want %v", hosts, got, want)
		}
	}
}
