package cli

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// stackDirName is the folder compose init creates in the current directory.
const stackDirName = "zero7"

// locationFile remembers where compose init put the stack, so every later command finds it
// from any folder. Replaced in tests.
var locationFile = func() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "zero7ctl", "stack"), nil
}

// rememberedStack is the stack directory compose init or move wrote down ("" if none).
func rememberedStack() string {
	f, err := locationFile()
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(f)
	if err != nil {
		return ""
	}
	dir := strings.TrimSpace(string(b))
	if !filepath.IsAbs(dir) {
		return ""
	}
	return dir
}

// rememberStack writes the stack directory down for later commands.
func rememberStack(dir string) error {
	f, err := locationFile()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
		return err
	}
	return writeFileAtomic(f, []byte(dir+"\n"))
}

// forgetStack removes the note (teardown); a different stack written down stays.
func forgetStack(dir string) error {
	if rememberedStack() != dir {
		return nil
	}
	f, err := locationFile()
	if err != nil {
		return err
	}
	if err := os.Remove(f); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// legacyStack is where release builds before v1.1 put the stack.
func legacyStack() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, stackDirName)
}

// releaseStackRoot finds the stack of a release build: ZERO7_HOME, the remembered location,
// a stack in the old place ~/zero7, else (forInit) a new one in ./zero7.
func releaseStackRoot(forInit bool) (string, error) {
	if h := os.Getenv(homeEnv); h != "" {
		return filepath.Abs(h)
	}
	if dir := rememberedStack(); dir != "" {
		return dir, nil
	}
	if old := legacyStack(); old != "" {
		if _, err := os.Stat(filepath.Join(old, "docker-compose", ".env")); err == nil {
			return old, nil
		}
	}
	if !forInit {
		return "", errNoStack
	}
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	return filepath.Join(wd, stackDirName), nil
}

// errNoStack: a release build without a compose stack (zero7ctl update skips the stack then).
var errNoStack = errors.New("no stack set up yet: run zero7ctl compose setup in the folder that should hold it")

// menuStack describes the stack the menu works on.
func menuStack() string {
	root, err := stackRoot(&options{})
	if err != nil {
		return "none yet (zero7ctl compose setup creates ./" + stackDirName + ")"
	}
	return root
}

// rememberRelease writes the stack of a release build down; --root and ZERO7_HOME choose it
// each time anyway, development builds use the repository.
func rememberRelease(o *options, root string) error {
	if o.root != "" || os.Getenv(homeEnv) != "" || !bundleAvailable() {
		return nil
	}
	return rememberStack(root)
}

// sameDir reports whether two paths name the same directory (after cleaning).
func sameDir(a, b string) bool { return filepath.Clean(a) == filepath.Clean(b) }
