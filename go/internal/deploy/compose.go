package deploy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"time"

	"github.com/benascode/zero-7/go/internal/pki"
)

// ComposeProject is the Compose project name of the stack. It differs from the development
// stack (docker-compose/compose.dev.yml, project "zero7-dev") so both can share a host without
// touching each other's containers and volumes.
const ComposeProject = "zero7"

// LegacyComposeProject is the project name of stacks set up before v1.1; compose up moves
// their data to ComposeProject.
const LegacyComposeProject = "zero7-prod"

// ComposeStack deploys the single-host stack in docker-compose/ with Docker Compose.
type ComposeStack struct {
	Run     Runner
	Docker  string
	Dir     string // docker-compose
	EnvFile string // default: <Dir>/.env
	Timeout time.Duration
	Pull    string // always (default), missing or never
	Log     io.Writer
	// Now is used for certificate renewal; tests set it.
	Now func() time.Time
	// DryRun skips writing certificates (the Runner skips the commands).
	DryRun bool
	// Verbose shows the compose command and its output; else only on failure.
	Verbose bool
}

// EnvPath is the settings file of the stack: EnvFile, or .env in Dir.
func (c ComposeStack) EnvPath() string {
	if c.EnvFile != "" {
		return c.EnvFile
	}
	return filepath.Join(c.Dir, ".env")
}

// Command is a docker compose command on the stack, e.g. Command("ps").
func (c ComposeStack) Command(args ...string) Cmd {
	return Cmd{Name: c.Docker, Args: append(composeBase(c.Dir, c.EnvPath()), args...)}
}

// CheckEnvFile requires the settings file to exist and to be private to its owner.
func CheckEnvFile(path string) error {
	st, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("settings file: %w (copy .env.example to .env and fill it in)", err)
	}
	if !st.Mode().IsRegular() {
		return fmt.Errorf("settings file %s is not a regular file", path)
	}
	// Windows keeps access in ACLs (the profile directory is private); Go shows no Unix mode there.
	if runtime.GOOS != "windows" && st.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("settings file %s is readable by others (mode %04o); run: chmod 600 %s", path, st.Mode().Perm(), path)
	}
	return nil
}

// Deploy prepares TLS for PostgreSQL, pulls the release images and starts the stack.
func (c ComposeStack) Deploy(ctx context.Context, rel Release) error {
	if err := rel.Validate(); err != nil {
		return err
	}
	pull := c.Pull
	if pull == "" {
		pull = "always"
	}
	if !slices.Contains([]string{"always", "missing", "never"}, pull) {
		return fmt.Errorf("invalid pull policy %q (always, missing or never)", pull)
	}
	env := c.EnvPath()
	if err := CheckEnvFile(env); err != nil {
		return err
	}
	// A localhost stack must not be published on the network.
	if _, err := os.Stat(filepath.Join(c.Dir, LocalhostOverride)); IsLocalStack(env) && err != nil {
		return fmt.Errorf("the hosts end in .localhost, but %s is missing: %w", LocalhostOverride, err)
	}
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	// Lock first: certificates and containers change together, one deploy at a time.
	tlsDir := filepath.Join(c.Dir, "tls")
	renewed, digest := false, ""
	if !c.DryRun {
		unlock, err := lockStack(c.Dir)
		if err != nil {
			return err
		}
		defer unlock()
		created, err := pki.EnsureServerTLS(tlsDir, TLSHosts, now())
		if err != nil {
			return err
		}
		if created {
			fmt.Fprintln(c.Log, "-> new TLS certificate for PostgreSQL and NATS written to tls/")
		}
		// Recreate whenever the certificate differs from the last deployed one: also after
		// `zero7ctl compose certs --force` or a deploy that failed after a renewal.
		if digest, err = tlsDigest(tlsDir); err != nil {
			return err
		}
		renewed = created || deployedDigest(tlsDir) != digest
	}
	scale, err := scaleArgs(ctx, c.Run, c.Docker, DefaultScaleRules)
	if err != nil {
		return err
	}

	// The release given on the command line wins over values in the settings file.
	rv := rel.Env()
	natsConfig, err := configDigest(c.Dir, "nats.conf")
	if err != nil {
		return err
	}
	caddyConfig, err := configDigest(c.Dir, "Caddyfile")
	if err != nil {
		return err
	}
	rv = append(rv, "ZERO7_NATS_CONFIG="+natsConfig, "ZERO7_CADDY_CONFIG="+caddyConfig)
	args := append(composeBase(c.Dir, env), "up", "--detach")
	if rel.Registry == LocalRegistry {
		// The project images carry pull_policy never (ZERO7_PULL_POLICY); "--pull" would
		// override it, so the other images keep compose's default (pull when missing).
		fmt.Fprintln(c.Log, "-> local images: never pulled")
	} else {
		args = append(args, "--pull", pull)
		rv = append(rv, "ZERO7_PULL_POLICY="+pull)
	}
	args = append(args, "--wait", "--wait-timeout", fmt.Sprint(int(c.Timeout.Seconds())), "--remove-orphans")
	args = append(args, scale...)
	if renewed {
		// PostgreSQL and the services read the certificate only at start.
		args = append(args, "--force-recreate")
	}
	verbose := c.Verbose || c.DryRun
	cmd := Cmd{Name: c.Docker, Args: args, Env: rv, Quiet: !verbose}
	if verbose {
		fmt.Fprintf(c.Log, "-> %s\n", cmd)
	} else {
		fmt.Fprintln(c.Log, "-> starting the stack (pulls the images, waits until every service is healthy)")
	}
	out, err := c.Run.Run(ctx, cmd)
	if len(out) > 0 && (verbose || err != nil) {
		_, _ = c.Log.Write(out)
	}
	if err != nil || c.DryRun {
		return err
	}
	return os.WriteFile(filepath.Join(tlsDir, deployedCertFile), []byte(digest+"\n"), 0o600)
}

// RenewServerTLS creates or renews the PostgreSQL and NATS certificate of the compose stack in
// composeDir/tls (all files with force) under the stack lock, so it never runs during a
// deploy or a scaling step. The running stack keeps the old certificate until the next
// deploy; the autoscaler pauses meanwhile (CertPending).
func RenewServerTLS(composeDir string, force bool, now time.Time) (bool, error) {
	dir := filepath.Join(composeDir, "tls")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return false, err
	}
	unlock, err := lockStack(composeDir)
	if err != nil {
		return false, err
	}
	defer unlock()
	if force {
		for _, f := range []string{pki.CAFile, pki.CertFile, pki.KeyFile} {
			if err := os.Remove(filepath.Join(dir, f)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return false, err
			}
		}
	}
	return pki.EnsureServerTLS(dir, TLSHosts, now)
}

// CertPending reports a certificate on disk that the running stack does not use yet:
// new replicas would trust the new CA while PostgreSQL still serves the old certificate.
// False when no deploy recorded a certificate yet.
func CertPending(composeDir string) bool {
	dir := filepath.Join(composeDir, "tls")
	deployed := deployedDigest(dir)
	if deployed == "" {
		return false
	}
	current, err := tlsDigest(dir)
	return err != nil || current != deployed
}

// TLSHosts are the services of the compose stack that serve the private certificate.
var TLSHosts = []string{"postgres", "nats", "mailpit"}

// deployedCertFile records the digest of the certificate the running stack uses.
const deployedCertFile = ".deployed-cert"

// tlsDigest covers CA, certificate and key: a renewal interrupted after any of them
// differs from the deployed set.
func tlsDigest(dir string) (string, error) {
	h := sha256.New()
	for _, f := range []string{pki.CAFile, pki.CertFile, pki.KeyFile} {
		b, err := os.ReadFile(filepath.Join(dir, f))
		if err != nil {
			return "", err
		}
		sum := sha256.Sum256(b)
		h.Write(sum[:])
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// configDigest identifies a configuration file that a service reads only at start (nats.conf:
// logins and permissions; Caddyfile: hosts and routes). The digest is part of the service's
// environment, so compose recreates the container when the file changes; for NATS before the
// services that need the new permissions start.
func configDigest(dir, name string) (string, error) {
	b, err := os.ReadFile(filepath.Join(dir, name))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:8]), nil
}

// deployedDigest is empty if nothing was deployed yet (or the record is unreadable).
func deployedDigest(dir string) string {
	b, err := os.ReadFile(filepath.Join(dir, deployedCertFile))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return ""
	}
	return string(bytes.TrimSpace(b))
}
