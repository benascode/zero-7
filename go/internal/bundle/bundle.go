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
	"docker-compose/mailpit.caddy",
	"docker-compose/nats.conf",
	"docker-compose/.env.example",
	"docker-compose/zero7-autoscale.service",
	"kubernetes/base/db/setup.sql",
}

// Trees are folders whose manifests go into the bundle too (zero7ctl openshift setup works on
// a copy). Only Bundled files: local secret files (*.env) never.
var Trees = []string{"kubernetes"}

// Bundled reports whether a file of a Tree goes into the bundle.
func Bundled(name string) bool {
	switch path.Ext(name) {
	case ".yml", ".sql", ".example":
		return true
	}
	return false
}

// TreeFiles lists the bundled files below a Tree (slash paths from the repository root).
func TreeFiles(tree string) ([]string, error) {
	if files == nil {
		return nil, errors.New("this zero7ctl build carries no stack files (use a release build or --root)")
	}
	var names []string
	err := fs.WalkDir(files, tree, func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && Bundled(name) {
			names = append(names, name)
		}
		return nil
	})
	return names, err
}

// InstallTree writes the bundled files of a Tree below root.
func InstallTree(root, tree string) error {
	names, err := TreeFiles(tree)
	if err != nil {
		return err
	}
	for _, name := range names {
		data, err := Read(name)
		if err != nil {
			return err
		}
		if err := writeFile(filepath.Join(root, filepath.FromSlash(name)), data); err != nil {
			return fmt.Errorf("install %s: %w", name, err)
		}
	}
	return nil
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
