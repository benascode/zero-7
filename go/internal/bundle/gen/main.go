// Command gen copies the stack files (bundle.Paths) from the repository into
// go/internal/bundle/files for release builds (go generate, then go build -tags bundle).
package main

import (
	"fmt"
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
	for _, name := range bundle.Paths {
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
