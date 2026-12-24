//go:build bundle

package bundle

import (
	"embed"
	"io/fs"
)

// Written by go generate (gen copies Paths from the repository); release builds only.
//
//go:embed all:files
var embedded embed.FS

func init() {
	sub, err := fs.Sub(embedded, "files")
	if err != nil {
		panic(err)
	}
	files = sub
}
