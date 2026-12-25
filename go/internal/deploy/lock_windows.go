//go:build windows

package deploy

import (
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// lockStack is a no-op on Windows; the compose target runs on Linux hosts.
func lockStack(string) (func(), error) { return func() {}, nil }

// LockDir takes an exclusive lock on a working folder or fails at once when another zero7ctl
// holds it (e.g. two runs of azure setup or rotate). The caller must call the returned function.
func LockDir(dir string) (func(), error) {
	f, err := os.OpenFile(filepath.Join(dir, ".zero7.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("lock: %w", err)
	}
	h := windows.Handle(f.Fd())
	ol := new(windows.Overlapped)
	if err := windows.LockFileEx(h, windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, ol); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("another zero7ctl works in %s (lock: %w)", dir, err)
	}
	return func() {
		_ = windows.UnlockFileEx(h, 0, 1, 0, ol)
		_ = f.Close()
	}, nil
}
