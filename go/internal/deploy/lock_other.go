//go:build !unix

package deploy

// lockStack is a no-op where flock is unavailable; the compose target runs on Linux hosts.
func lockStack(string) (func(), error) { return func() {}, nil }
