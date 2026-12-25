package cli

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCompletionInstallAddsTheLinesOnce(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	rc := filepath.Join(home, ".zshrc")
	if err := os.WriteFile(rc, []byte("export A=1"), 0o600); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if out, errOut, code := run(t, "completion", "install", "--shell", "zsh"); code != 0 {
			t.Fatalf("exit %d: %s %s", code, out, errOut)
		}
	}
	b, _ := os.ReadFile(rc)
	if strings.Count(string(b), completionMarker) != 1 || !strings.Contains(string(b), "export A=1\n"+completionMarker+"\n(( $+functions[compdef] ))") ||
		!strings.Contains(string(b), "source <(zero7ctl completion zsh)") {
		t.Errorf(".zshrc:\n%s", b)
	}
	if _, _, code := run(t, "completion", "install", "--shell", "tcsh"); code == 0 {
		t.Error("unknown shell accepted")
	}
	if _, _, code := run(t, "completion", "install", "--shell", "fish"); code != 0 {
		t.Fatal("fish")
	}
	if b, err := os.ReadFile(filepath.Join(home, ".config", "fish", "completions", "zero7ctl.fish")); err != nil || !strings.Contains(string(b), "zero7ctl") {
		t.Errorf("fish file: %v", err)
	}
}
