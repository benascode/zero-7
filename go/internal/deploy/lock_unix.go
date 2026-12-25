//go:build unix

package deploy

import (
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// lockStack takes an exclusive lock on the compose directory so a deploy and the
// autoscaler never run `docker compose up` at the same time. The caller must call the
// returned function to release it.
func lockStack(dir string) (func(), error) {
	f, err := os.OpenFile(filepath.Join(dir, ".zero7.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("lock: %w", err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("lock: %w", err)
	}
	return func() {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}, nil
}

// LockDir takes an exclusive lock on a working folder or fails at once when another zero7ctl
// holds it (e.g. two runs of azure setup or rotate). The caller must call the returned function.
func LockDir(dir string) (func(), error) {
	f, err := os.OpenFile(filepath.Join(dir, ".zero7.lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("lock: %w", err)
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("another zero7ctl works in %s (lock: %w)", dir, err)
	}
	return func() {
		_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
		_ = f.Close()
	}, nil
}
