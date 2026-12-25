// Command gen copies the stack files (bundle.Paths) from the repository into
// go/internal/bundle/files for release builds (go generate, then go build -tags bundle).
package main

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/benascode/zero-7/go/internal/bundle"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gen:", err)
		os.Exit(1)
	}
}

func run() error {
	// go generate runs in the package directory, go/internal/bundle.
	root := filepath.Join("..", "..", "..")
	if err := os.RemoveAll("files"); err != nil {
		return err
	}
	names := append([]string(nil), bundle.Paths...)
	for _, tree := range bundle.Trees {
		err := filepath.WalkDir(filepath.Join(root, tree), func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			if d.Type().IsRegular() && bundle.Bundled(filepath.ToSlash(rel)) {
				names = append(names, filepath.ToSlash(rel))
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	for _, name := range names {
		data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(name)))
		if err != nil {
			return err
		}
		dst := filepath.Join("files", filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil { //nolint:gosec // G301: build input
			return err
		}
		if err := os.WriteFile(dst, data, 0o644); err != nil { //nolint:gosec // G306: build input
			return err
		}
	}
	return nil
}
