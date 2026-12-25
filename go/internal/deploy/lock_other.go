//go:build !unix && !windows

package deploy

// lockStack is a no-op where flock is unavailable; the compose target runs on Linux hosts.
func lockStack(string) (func(), error) { return func() {}, nil }

// LockDir is a no-op on platforms without file locks.
func LockDir(string) (func(), error) { return func() {}, nil }
