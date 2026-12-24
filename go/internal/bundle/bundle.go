// Package bundle carries the files of the single-host stack (Docker Compose) in release builds
// of zero7ctl, so a downloaded binary sets up and updates the stack without a repository
// checkout. Development builds carry none and work on the repository itself.
package bundle

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
)

//go:generate go run ./gen

// Paths are the files of the stack, relative to the repository root. They keep the
// repository layout: compose.yml mounts ../kubernetes/base/db/setup.sql.
var Paths = []string{
	"docker-compose/compose.yml",
	"docker-compose/compose.localhost.yml",
	"docker-compose/Caddyfile",
	"docker-compose/nats.conf",
	"docker-compose/.env.example",
	"docker-compose/zero7-autoscale.service",
	"kubernetes/base/db/setup.sql",
}

// files holds Paths in release builds (build tag bundle, see embed.go) and is nil otherwise.
var files fs.FS

// Available reports whether this build carries the stack files.
func Available() bool { return files != nil }

// Read returns one of Paths.
func Read(name string) ([]byte, error) {
	if files == nil {
		return nil, errors.New("this zero7ctl build carries no stack files (use a release build or --root)")
	}
	return fs.ReadFile(files, name)
}

// Install writes Paths below root and replaces older copies: they belong to the release.
// Settings (.env) and certificates (tls/) are not part of the bundle and stay untouched.
func Install(root string) error {
	for _, name := range Paths {
		data, err := Read(name)
		if err != nil {
			return err
		}
		dst := filepath.Join(root, filepath.FromSlash(name))
		if old, err := os.ReadFile(dst); err == nil && bytes.Equal(old, data) {
			continue
		}
		if err := writeFile(dst, data); err != nil {
			return fmt.Errorf("install %s: %w", name, err)
		}
	}
	return nil
}

// writeFile replaces dst atomically, so a stack never sees half a compose.yml.
func writeFile(dst string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil { //nolint:gosec // G301: config files, not secrets
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), "."+path.Base(filepath.ToSlash(dst))+".*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, werr := tmp.Write(data)
	if err := errors.Join(werr, tmp.Chmod(0o644), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dst)
}
