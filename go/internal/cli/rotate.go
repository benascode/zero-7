package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/azure"
	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/httpx"
	"github.com/benascode/zero-7/go/internal/kube"
	"github.com/benascode/zero-7/go/internal/stock"
)

// Replaced in tests.
var (
	rotateVault         = azure.RotateSecrets
	setAllowedAddresses = azure.SetAllowedAddresses
	superadminSignIn    = checkSuperadmin
	superadminRotate    = rotateSuperadmin
	dbSetup             = runDBSetup
	azureCluster        = func(ctx context.Context, cred azcore.TokenCredential, sub, rg string) (cluster, error) {
		cfg, err := azure.RESTConfig(ctx, cred, sub, rg, "aks-"+azureName)
		if err != nil {
			return nil, err
		}
		return kube.New(cfg)
	}
)

// azureName is the name parameter of the ARM template (resource names kv-<name>-<suffix>, ...).
const azureName = "z7-demo"

// Files of a rotation in the overlay of the working folder. They exist only while one runs.
const (
	rotationState   = "rotation.env"
	previousSecrets = "secrets.env.previous" //nolint:gosec // G101: a file name, not a credential
	nextSecrets     = "secrets.env.next"     //nolint:gosec // G101: a file name, not a credential
)

// azureGitignore is the .gitignore of the working folder: every file with secrets.
const azureGitignore = "# secrets of zero7ctl azure setup\n*.env\n*.env.previous\n*.env.next\n"

// The steps of a rotation in order; rotation.env records the last one done, so a run after a
// failure goes on with the next.
var rotationSteps = []string{"vault", "sync", "db-setup", "statefulsets", "deployments", "superadmin"}

// secretsDue is the due date of the app secrets saved by setup or the last rotation, else a
// year from now.
func secretsDue(saved map[string]string, now time.Time) time.Time {
	if n, err := strconv.ParseInt(saved["SECRETS_DUE"], 10, 64); err == nil && n > 0 {
		return time.Unix(n, 0).UTC()
	}
	return now.AddDate(1, 0, 0).UTC().Truncate(time.Hour)
}

// noPendingRotation refuses a setup while a rotation is unfinished: its secrets.env holds new
// values that the database and the services do not all have yet.
func noPendingRotation(overlay string) error {
	for _, f := range []string{rotationState, previousSecrets} {
		if _, err := os.Stat(filepath.Join(overlay, f)); err == nil {
			return errors.New("a rotation of the secrets is unfinished: run zero7ctl azure rotate first")
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// writePrivateFile replaces path (0600) so that a crash leaves the old or the new content.
func writePrivateFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), "."+filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err := f.Chmod(0o600); err != nil {
		_ = f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	return syncDir(filepath.Dir(path))
}

// syncDir makes renames and removals in dir durable before an external step depends on them.
// Windows has no fsync of a folder; NTFS journals the metadata itself.
func syncDir(dir string) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	return errors.Join(d.Sync(), d.Close())
}

// ensureGitignore adds the patterns of azureGitignore that a .gitignore of the working folder
// (e.g. of an older zero7ctl) lacks, keeping its other rules.
func ensureGitignore(dir string) error {
	path := filepath.Join(dir, ".gitignore")
	b, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	have := map[string]bool{}
	for _, l := range strings.Split(string(b), "\n") {
		have[strings.TrimSpace(l)] = true
	}
	out := string(b)
	for _, l := range strings.Split(azureGitignore, "\n") {
		if l == "" || have[l] {
			continue
		}
		if out != "" && !strings.HasSuffix(out, "\n") {
			out += "\n"
		}
		out += l + "\n"
	}
	if out == string(b) {
		return nil
	}
	return writePrivateFile(path, []byte(out))
}

func exists(path string) (bool, error) {
	_, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return err == nil, err
}

// rotation is the state of a rotation in the overlay of a working folder.
type rotation struct {
	overlay string
	// id tells the annotations of this rotation (force-sync, restarts) from earlier ones.
	id   string
	due  time.Time
	done string
}

func (r *rotation) save() error {
	return writePrivateFile(filepath.Join(r.overlay, rotationState),
		fmt.Appendf(nil, "ID=%s\nDUE=%d\nDONE=%s\n", r.id, r.due.Unix(), r.done))
}

// loadRotation reads the state of an unfinished rotation; nil without one.
func loadRotation(overlay string) (*rotation, error) {
	path := filepath.Join(overlay, rotationState)
	state, err := deploy.ReadEnv(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	n, err := strconv.ParseInt(state["DUE"], 10, 64)
	if err != nil || state["ID"] == "" || (state["DONE"] != "" && !slices.Contains(rotationSteps, state["DONE"])) {
		return nil, fmt.Errorf("%s is damaged", path)
	}
	return &rotation{overlay: overlay, id: state["ID"], due: time.Unix(n, 0).UTC(), done: state["DONE"]}, nil
}

// pending reports whether step still has to run.
func (r *rotation) pending(step string) bool {
	return slices.Index(rotationSteps, step) > slices.Index(rotationSteps, r.done)
}

// startRotation moves the secrets aside and writes new ones, or picks up a started rotation.
// The order (new file, state, then the renames) leaves a state it can resume at every point.
func startRotation(overlay string, now time.Time) (r *rotation, fresh bool, err error) {
	path := filepath.Join(overlay, "secrets.env")
	prev, next := filepath.Join(overlay, previousSecrets), filepath.Join(overlay, nextSecrets)
	r, err = loadRotation(overlay)
	if err != nil {
		return nil, false, err
	}
	if r == nil {
		if ok, err := exists(prev); err != nil || ok {
			return nil, false, fmt.Errorf("%s exists without %s: restore secrets.env from the Key Vault", prev, rotationState)
		}
		if err := deploy.CheckEnvFile(path); err != nil {
			return nil, false, err
		}
		// A new file of a run that stopped before it started: never used, so replaced.
		if err := os.Remove(next); err != nil && !errors.Is(err, os.ErrNotExist) {
			return nil, false, err
		}
		b, err := newSecretsFile()
		if err != nil {
			return nil, false, err
		}
		if err := deploy.WriteEnv(next, b); err != nil {
			return nil, false, err
		}
		id, err := alnum(12)
		if err != nil {
			return nil, false, err
		}
		r = &rotation{overlay: overlay, id: id, due: now.AddDate(1, 0, 0).UTC().Truncate(time.Hour)}
		if err := r.save(); err != nil {
			return nil, false, err
		}
		fresh = true
	}
	if ok, err := exists(prev); err != nil {
		return nil, false, err
	} else if !ok {
		if err := os.Rename(path, prev); err != nil {
			return nil, false, err
		}
		if err := syncDir(overlay); err != nil {
			return nil, false, err
		}
	}
	if ok, err := exists(path); err != nil {
		return nil, false, err
	} else if !ok {
		if err := os.Rename(next, path); err != nil {
			return nil, false, fmt.Errorf("the new secrets of the rotation are lost (%w): restore %s as secrets.env, then remove %s", err, previousSecrets, rotationState)
		}
		if err := syncDir(overlay); err != nil {
			return nil, false, err
		}
	}
	for _, f := range []string{path, prev} {
		if err := deploy.CheckEnvFile(f); err != nil {
			return nil, false, err
		}
	}
	return r, fresh, nil
}

// finish records the new due date in setup.env and removes the files of the rotation.
func (r *rotation) finish(saved map[string]string) error {
	saved["SECRETS_DUE"] = strconv.FormatInt(r.due.Unix(), 10)
	if err := writeSetupEnv(r.overlay, saved); err != nil {
		return err
	}
	// The state last: a run after a stop in between finds it and cleans up only.
	for _, f := range []string{previousSecrets, rotationState} {
		if err := os.Remove(filepath.Join(r.overlay, f)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return syncDir(r.overlay)
}

type rotateOptions struct {
	dir, tenant, cidr string
	yes               bool
	timeout           time.Duration
}

func newAzureRotateCmd(in *bufio.Reader, interactive bool, stdout io.Writer) *cobra.Command {
	ro := &rotateOptions{}
	cmd := &cobra.Command{
		Use:   "rotate",
		Short: "New values for all secrets of azure setup (due once a year)",
		Long: "Writes new database, NATS, S3, cookie and superadmin passwords into the Key Vault (due again in a\n" +
			"year) and the database server, lets External Secrets read them at once, sets the database logins,\n" +
			"restarts NATS and SeaweedFS, then the services, and gives superadmin its new password. Nothing else\n" +
			"of the infrastructure or the data changes. The services are unavailable for a few minutes and\n" +
			"signed-in staff sign in again: rotate outside opening hours. A run after a failure goes on where\n" +
			"it stopped; setup waits until the rotation is done.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			if !interactive && !ro.yes {
				return errors.New("not on a terminal: run with --yes")
			}
			return runAzureRotate(c.Context(), ro, in, interactive && !ro.yes, stdout)
		},
	}
	f := cmd.Flags()
	f.StringVar(&ro.dir, "dir", azureDir, "working folder of azure setup")
	f.StringVar(&ro.tenant, "tenant", "", "tenant of the browser sign-in (default: the one of setup)")
	f.StringVar(&ro.cidr, "allowed-address", "", "new address allowed to reach the cluster API (CIDR), when yours changed")
	f.BoolVarP(&ro.yes, "yes", "y", false, "do not ask")
	f.DurationVar(&ro.timeout, "timeout", 20*time.Minute, "timeout for the database setup and the restarts")
	return cmd
}

func runAzureRotate(ctx context.Context, ro *rotateOptions, in *bufio.Reader, ask bool, stdout io.Writer) error {
	dir, err := filepath.Abs(ro.dir)
	if err != nil {
		return err
	}
	overlay := filepath.Join(dir, azureOverlay)
	saved, err := deploy.ReadEnv(filepath.Join(overlay, "setup.env"))
	if err != nil || saved["SUFFIX"] == "" {
		return fmt.Errorf("%s holds no azure setup (--dir: the folder of setup)", dir)
	}
	unlock, err := deploy.LockDir(dir)
	if err != nil {
		return err
	}
	defer unlock()
	if ro.tenant == "" {
		ro.tenant = saved["TENANT"]
	}
	oo := &openshiftOptions{domain: saved["DOMAIN"]}
	if err := oo.hosts(); err != nil {
		return err
	}
	apiURL := "https://" + oo.api
	if err := stock.CheckURL(apiURL); err != nil {
		return err
	}

	if ro.cidr != "" {
		if _, n, err := net.ParseCIDR(ro.cidr); err != nil || n.IP.To4() == nil {
			return fmt.Errorf("allowed address %q is not an IPv4 CIDR like 203.0.113.10/32", ro.cidr)
		}
	}
	// Before any file with secrets appears: also a folder of an older zero7ctl ignores them.
	if err := ensureGitignore(dir); err != nil {
		return err
	}
	pending, err := loadRotation(overlay)
	if err != nil {
		return err
	}
	if pending != nil && pending.done == rotationSteps[len(rotationSteps)-1] {
		// Every step is done; the last run stopped while cleaning up.
		return pending.finish(saved)
	}

	cred, err := azureCredential(ro.tenant, stdout)
	if err != nil {
		return err
	}
	sub, rg := saved["SUBSCRIPTION"], saved["RESOURCE_GROUP"]
	if pending == nil {
		current, err := deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
		if err != nil {
			return err
		}
		// The old superadmin password must work: the rotation changes it with this sign-in.
		if err := superadminSignIn(ctx, apiURL, current["SUPERADMIN_PASSWORD"]); err != nil {
			return fmt.Errorf("superadmin does not sign in with the password of %s (%w): set it back first (zero7ctl user password)", dir, err)
		}
	}
	if ask {
		question := "Rotate all secrets (the shop and the till stop for a few minutes, staff signs in again)?"
		if pending != nil {
			question = "Finish the rotation of the secrets?"
		}
		if ro.cidr != "" {
			question += " The cluster API will only be reachable from " + ro.cidr + "."
		}
		answer, err := askLine(ctx, in, stdout, question+" Type yes")
		if err != nil {
			return err
		}
		if answer != "yes" {
			return errors.New("nothing changed")
		}
	}
	if ro.cidr != "" {
		fmt.Fprintln(stdout, "-> cluster API allowed from", ro.cidr)
		if err := setAllowedAddresses(ctx, cred, sub, rg, "aks-"+azureName, []string{ro.cidr}); err != nil {
			return err
		}
		saved["ALLOWED_ADDRESS"] = ro.cidr
		if err := writeSetupEnv(overlay, saved); err != nil {
			return err
		}
	}
	// The cluster of this setup (not whatever the kubeconfig points at), and every right the
	// steps need, before anything changes: a rotation must be able to finish.
	k, err := azureCluster(ctx, cred, sub, rg)
	if err != nil {
		return err
	}
	if err := rotationPreflight(ctx, k); err != nil {
		return err
	}
	r, fresh, err := startRotation(overlay, time.Now())
	if err != nil {
		return err
	}
	if !fresh {
		fmt.Fprintf(stdout, "-> resuming the rotation after step %q\n", r.done)
	}
	secrets, err := secretsByName(filepath.Join(overlay, "secrets.env"), saved["SUFFIX"])
	if err != nil {
		return err
	}
	previous, err := secretsByName(filepath.Join(overlay, previousSecrets), saved["SUFFIX"])
	if err != nil {
		return err
	}
	id := r.id
	steps := map[string]func() error{
		"vault": func() error {
			return rotateVault(ctx, cred, sub, rg, azureName, saved["SUFFIX"], secrets,
				secrets["zero7-db-admin-password"], r.due, stdout)
		},
		"sync": func() error {
			fmt.Fprintln(stdout, "-> External Secrets reads the new secrets")
			return k.SyncExternalSecrets(ctx, deploy.Namespace, deploy.PartOfSelector, id, secrets, 5*time.Minute)
		},
		"db-setup": func() error {
			fmt.Fprintln(stdout, "-> database logins (db-setup)")
			return dbSetup(ctx, k, dir, ro.timeout)
		},
		"statefulsets": func() error {
			fmt.Fprintln(stdout, "-> restarting NATS and SeaweedFS")
			if err := k.RestartStatefulSets(ctx, deploy.Namespace, deploy.PartOfSelector, id); err != nil {
				return err
			}
			return k.WaitStatefulSets(ctx, deploy.Namespace, deploy.PartOfSelector, ro.timeout)
		},
		"deployments": func() error {
			fmt.Fprintln(stdout, "-> restarting the services")
			if err := k.RestartDeployments(ctx, deploy.Namespace, deploy.PartOfSelector, id); err != nil {
				return err
			}
			return k.WaitDeployments(ctx, deploy.Namespace, deploy.PartOfSelector, ro.timeout)
		},
		"superadmin": func() error {
			return superadminRotate(ctx, apiURL, previous["zero7-superadmin-password"], secrets["zero7-superadmin-password"], stdout)
		},
	}
	for _, step := range rotationSteps {
		if !r.pending(step) {
			continue
		}
		if err := steps[step](); err != nil {
			return fmt.Errorf("rotation step %s: %w (zero7ctl azure rotate goes on from here)", step, err)
		}
		r.done = step
		if err := r.save(); err != nil {
			return err
		}
	}
	if err := r.finish(saved); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Secrets rotated; next rotation due on %s. zero7ctl azure password copies the new superadmin password.\n",
		r.due.Format(time.DateOnly))
	return nil
}

// writeSetupEnv replaces setup.env with the values of saved.
func writeSetupEnv(overlay string, saved map[string]string) error {
	var b strings.Builder
	for _, k := range slices.Sorted(maps.Keys(saved)) {
		line, err := deploy.EnvLine(k, saved[k])
		if err != nil {
			return err
		}
		b.WriteString(line)
	}
	return writePrivateFile(filepath.Join(overlay, "setup.env"), []byte(b.String()))
}

// rotationPreflight checks that the cluster answers, holds the setup and lets the signed-in
// user do every step of the rotation.
func rotationPreflight(ctx context.Context, k cluster) error {
	if _, found, err := k.Secret(ctx, deploy.Namespace, "zero7-api-secrets"); err != nil {
		return fmt.Errorf("no access to the cluster API (%w): if your address changed, give --allowed-address", err)
	} else if !found {
		return fmt.Errorf("the cluster holds no zero-7 (secret zero7-api-secrets in %s)", deploy.Namespace)
	}
	for _, c := range []struct{ verb, group, resource string }{
		{"patch", "external-secrets.io", "externalsecrets"}, {"get", "", "secrets"},
		// db-setup goes on with server-side apply: create and patch.
		{"delete", "batch", "jobs"}, {"create", "batch", "jobs"}, {"patch", "batch", "jobs"},
		{"create", "", "configmaps"}, {"patch", "", "configmaps"},
		{"patch", "apps", "statefulsets"}, {"patch", "apps", "deployments"},
	} {
		ok, err := k.CanI(ctx, c.verb, c.group, c.resource, deploy.Namespace)
		if err != nil {
			return err
		}
		if !ok {
			return fmt.Errorf("you may not %s %s in %s: the rotation needs it", c.verb, c.resource, deploy.Namespace)
		}
	}
	return nil
}

// secretsByName reads a secrets.env of azure setup as values by Key Vault name.
func secretsByName(path, suffix string) (map[string]string, error) {
	env, err := deploy.ReadEnv(path)
	if err != nil {
		return nil, err
	}
	m := map[string]string{"zero7-s3-access-key-id": "zero7-" + suffix}
	for name, key := range azureSecretNames {
		if env[key] == "" {
			return nil, fmt.Errorf("%s lacks %s", path, key)
		}
		m[name] = env[key]
	}
	return m, nil
}

// runDBSetup runs the job zero7-db-setup of the working copy again: it sets the passwords of the
// database logins from the secrets. Its image is pinned in the manifest, not by the release.
func runDBSetup(ctx context.Context, k cluster, dir string, timeout time.Duration) error {
	tag := Commit
	if tag == "" {
		tag = "dev"
	}
	manifests, err := deploy.Render(filepath.Join(dir, "kubernetes"), deploy.Azure, deploy.Release{Registry: deploy.DefaultRegistry, Tag: tag})
	if err != nil {
		return err
	}
	job, err := deploy.Select(manifests, func(kind, name string) bool {
		// The ConfigMap with setup.sql carries the hash suffix of the generator.
		return (kind == "Job" && name == "zero7-db-setup") || (kind == "ConfigMap" && strings.HasPrefix(name, "zero7-db-setup"))
	})
	if err != nil {
		return err
	}
	const selector = "app.kubernetes.io/component=db-setup"
	if err := k.DeleteJobs(ctx, deploy.Namespace, selector, timeout); err != nil {
		return err
	}
	if err := k.Apply(ctx, job); err != nil {
		return err
	}
	return k.WaitJobs(ctx, deploy.Namespace, selector, timeout)
}

func superadminClient(apiURL string) *stock.Client {
	return &stock.Client{APIURL: apiURL, HTTP: &http.Client{Transport: httpx.Transport("", false), Timeout: time.Minute,
		CheckRedirect: stock.NoRedirects}}
}

func checkSuperadmin(ctx context.Context, apiURL, password string) error {
	sc := superadminClient(apiURL)
	if err := sc.Login(ctx, "superadmin", password); err != nil {
		return err
	}
	sc.Logout(context.WithoutCancel(ctx))
	return nil
}

// rotateSuperadmin gives the account superadmin the new password: signed in with the old one,
// or nothing to do when the new one works already (the answer of an earlier run was lost).
func rotateSuperadmin(ctx context.Context, apiURL, old, next string, stdout io.Writer) error {
	sc := superadminClient(apiURL)
	if err := sc.Login(ctx, "superadmin", old); err != nil {
		if checkSuperadmin(ctx, apiURL, next) == nil {
			fmt.Fprintln(stdout, "-> superadmin has the new password already")
			return nil
		}
		return fmt.Errorf("sign-in as superadmin with the old password: %w", err)
	}
	defer sc.Logout(context.WithoutCancel(ctx))
	if err := stock.SetOwnPassword(ctx, sc, next); err != nil {
		return fmt.Errorf("new password of superadmin: %w", err)
	}
	fmt.Fprintln(stdout, "-> superadmin has its new password")
	return nil
}

// rotationSuperadminPassword is the superadmin password that works during an unfinished
// rotation: the old one until its step is done.
func rotationSuperadminPassword(overlay string) (string, bool) {
	state, err := deploy.ReadEnv(filepath.Join(overlay, rotationState))
	if err != nil || state["DONE"] == "superadmin" {
		return "", false
	}
	env, err := deploy.ReadEnv(filepath.Join(overlay, previousSecrets))
	if err != nil || env["SUPERADMIN_PASSWORD"] == "" {
		return "", false
	}
	return env["SUPERADMIN_PASSWORD"], true
}
