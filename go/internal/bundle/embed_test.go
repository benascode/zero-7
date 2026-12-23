//go:build bundle

package bundle

import (
	"regexp"
	"strings"
	"testing"
)

// Every file compose.yml mounts from the host is in the bundle, apart from the certificates
// zero7ctl writes itself (tls/).
func TestBundleHasEveryMountedFile(t *testing.T) {
	if !Available() {
		t.Fatal("release build without files (run go generate first)")
	}
	compose, err := Read("docker-compose/compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	mounts := regexp.MustCompile(`(?m)^\s+- (\.\.?/[^:]+):`).FindAllStringSubmatch(string(compose), -1)
	if len(mounts) == 0 {
		t.Fatal("no host mounts found")
	}
	for _, m := range mounts {
		src := m[1]
		if strings.HasPrefix(src, "./tls/") {
			continue
		}
		name := "docker-compose/" + strings.TrimPrefix(src, "./")
		if strings.HasPrefix(src, "../") {
			name = strings.TrimPrefix(src, "../")
		}
		if _, err := Read(name); err != nil {
			t.Errorf("compose.yml mounts %s, not in the bundle: %v", src, err)
		}
	}
}
