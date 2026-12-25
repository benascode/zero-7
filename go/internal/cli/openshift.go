package cli

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/bundle"
	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/httpx"
	"github.com/benascode/zero-7/go/internal/stock"
)

type openshiftOptions struct {
	dir, domain, shop, api, pos string
	name, email                 string
	database                    string // auto, cloudnative-pg, postgres-statefulset
	appuio                      string // auto, yes, no
	yes, sample                 bool
	// Own copies of the shared deploy flags: flags write their defaults when they are registered.
	kubectl, context, tag, registry, cosign, docker string
	timeout                                         time.Duration
}

// apply hands the cluster flags to the shared options.
func (oo *openshiftOptions) apply(o *options) {
	o.kubectl, o.context, o.tag, o.registry, o.cosign, o.docker = oo.kubectl, oo.context, oo.tag, oo.registry, oo.cosign, oo.docker
	o.timeout = oo.timeout
}

const defaultStoreName = "Demo Store"

// openshiftDir is the working folder of openshift setup: manifests and the generated secrets.
const openshiftDir = "zero7-openshift"

// overlayDir is the overlay openshift setup writes inside the working folder.
var overlayDir = filepath.Join("kubernetes", "overlays", "openshift")

// Replaced in tests.
var (
	waitInterval = 3 * time.Second
	// populateIn runs the base data step in the api pod of the cluster.
	populateIn = func(ctx context.Context, run deploy.Runner, kubectl, kubeContext string) error {
		args := []string{"exec", "-n", deploy.Namespace, "deploy/zero7-api", "--", "/nodejs/bin/node", "dist/scripts/populate.js"}
		if kubeContext != "" {
			args = append([]string{"--context", kubeContext}, args...)
		}
		out, err := run.Run(ctx, deploy.Cmd{Name: kubectl, Args: args, Quiet: true})
		if err != nil {
			return fmt.Errorf("populate: %w\n%s", err, out)
		}
		return nil
	}
)

func newOpenShiftCmd(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) *cobra.Command {
	oo := &openshiftOptions{}
	cmd := &cobra.Command{Use: "openshift", Short: "Set up or remove zero-7 on an OpenShift or OKD cluster (also APPUiO Cloud)"}
	setupCmd := &cobra.Command{
		Use:   "setup",
		Short: "Everything in one step: settings, secrets, namespace, signed release, base data and sample stock",
		Long: "Signs in with the current oc login. Asks for store name, e-mail and domain, writes the manifests\n" +
			"and new secrets to ./" + openshiftDir + " (kept: run setup again to update), creates the namespace\n" +
			deploy.Namespace + ", deploys the release of this zero7ctl and loads the base data and the sample stock.\n" +
			"PostgreSQL: CloudNativePG when its operator is installed, else a StatefulSet. APPUiO Cloud (found by\n" +
			"the API address) gets its components for the quota. Mail stays off, payment is the demo payment.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			oo.apply(o)
			return runOpenShiftSetup(c.Context(), o, oo, in, interactive && !oo.yes, stdout, stderr)
		},
	}
	f := setupCmd.Flags()
	f.StringVar(&oo.dir, "dir", openshiftDir, "working folder with the manifests and secrets")
	f.StringVar(&oo.domain, "domain", "", "domain of the hosts (default: the cluster's route domain, hosts zero7-www., zero7-api., zero7-kasse.)")
	f.StringVar(&oo.shop, "shop-host", "", "host of the shop (default from --domain)")
	f.StringVar(&oo.api, "api-host", "", "host of the API and dashboard (default from --domain)")
	f.StringVar(&oo.pos, "pos-host", "", "host of the till (default from --domain)")
	f.StringVar(&oo.name, "name", defaultStoreName, "legal name of the store")
	f.StringVar(&oo.email, "email", "", "e-mail address of the store (required)")
	f.StringVar(&oo.database, "database", "auto", "auto, cloudnative-pg or postgres-statefulset")
	f.StringVar(&oo.appuio, "appuio", "auto", "components for APPUiO Cloud's quota: auto, yes or no")
	f.BoolVar(&oo.sample, "sample", true, "import the fictional sample stock")
	f.BoolVarP(&oo.yes, "yes", "y", false, "take the flags as they are, ask nothing")
	f.StringVar(&oo.kubectl, "kubectl", "oc", "OpenShift CLI (oc; uses oc whoami and projects)")
	f.StringVar(&oo.context, "context", "", "kubeconfig context (default: current)")
	f.StringVar(&oo.tag, "tag", "", "image tag to deploy (default: the release of this zero7ctl)")
	f.StringVar(&oo.registry, "registry", deploy.DefaultRegistry, "image registry and path")
	f.DurationVar(&oo.timeout, "timeout", 0, "timeout for migrations and rollouts (default 15m, 30m with APPUiO's quota)")
	f.StringVar(&oo.cosign, "cosign", "", "cosign binary (default: from PATH, else the pinned cosign image through docker)")
	f.StringVar(&oo.docker, "docker", "docker", "docker binary (runs cosign when it is not installed)")

	var yes bool
	teardownCmd := &cobra.Command{
		Use:   "teardown",
		Short: "Delete the namespace " + deploy.Namespace + " with all data, and the working folder with its secrets",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			if !yes && !interactive {
				return errors.New("not on a terminal: confirm with --yes")
			}
			o.kubectl, o.context = oo.kubectl, oo.context
			return runOpenShiftTeardown(c.Context(), o, oo, in, !yes, stdout, stderr)
		},
	}
	teardownCmd.Flags().StringVar(&oo.dir, "dir", openshiftDir, "working folder of openshift setup")
	teardownCmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask")
	teardownCmd.Flags().StringVar(&oo.kubectl, "kubectl", "oc", "OpenShift CLI (oc; uses oc whoami and projects)")
	teardownCmd.Flags().StringVar(&oo.context, "context", "", "kubeconfig context (default: current)")
	cmd.AddCommand(setupCmd, teardownCmd)
	return cmd
}

// kube runs oc/kubectl with the chosen context.
func kube(ctx context.Context, o *options, run deploy.Runner, args ...string) ([]byte, error) {
	if o.context != "" {
		args = append([]string{"--context", o.context}, args...)
	}
	return run.Run(ctx, deploy.Cmd{Name: o.kubectl, Args: args, Quiet: true})
}

func runOpenShiftSetup(ctx context.Context, o *options, oo *openshiftOptions, in *bufio.Reader, ask bool, stdout, stderr io.Writer) error {
	if o.tag == "" {
		if Commit == "" {
			return errors.New("--tag is required (development build without a release)")
		}
		o.tag = Commit
	}
	run := runner(stderr)
	user, err := kube(ctx, o, run, "whoami")
	if err != nil {
		return fmt.Errorf("not signed in to a cluster: oc login first (%w)", err)
	}
	server, err := kube(ctx, o, run, "whoami", "--show-server")
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "cluster %s as %s\n", strings.TrimSpace(string(server)), strings.TrimSpace(string(user)))
	dir, err := filepath.Abs(oo.dir)
	if err != nil {
		return err
	}
	overlay := filepath.Join(dir, overlayDir)
	saved, _ := deploy.ReadEnv(filepath.Join(overlay, "setup.env"))
	// A second run keeps the answers of the first (flags win).
	for k, v := range map[string]*string{"STORE_LEGAL_NAME": &oo.name, "STORE_EMAIL": &oo.email, "SHOP_HOST": &oo.shop,
		"API_HOST": &oo.api, "POS_HOST": &oo.pos, "DATABASE": &oo.database, "APPUIO": &oo.appuio} {
		if strings.HasSuffix(k, "_HOST") && oo.domain != "" {
			continue // a new --domain gives new hosts
		}
		if saved[k] != "" && (*v == "" || *v == defaultStoreName || *v == "auto") {
			*v = saved[k]
		}
	}
	// An error is no installation: without the namespace, APPUiO answers forbidden.
	installed, err := kube(ctx, o, run, "get", "deployment", "zero7-api", "-n", deploy.Namespace, "--ignore-not-found", "-o", "name")
	running := err == nil && strings.TrimSpace(string(installed)) != ""
	if oo.domain == "" && oo.shop == "" {
		if out, err := kube(ctx, o, run, "get", "ingresses.config.openshift.io", "cluster", "-o", "jsonpath={.spec.domain}"); err == nil {
			oo.domain = strings.TrimSpace(string(out))
		}
	}
	if ask {
		fmt.Fprintln(stdout, "New installation in", dir, "(Enter keeps the value in brackets)")
		for _, q := range []struct {
			label string
			v     *string
		}{{"Store name", &oo.name}, {"Store e-mail", &oo.email}, {"Domain of the hosts", &oo.domain}} {
			if q.v == &oo.domain && oo.shop != "" {
				continue
			}
			if *q.v, err = askValue(ctx, in, stdout, q.label, *q.v); err != nil {
				return err
			}
		}
	}
	if err := oo.hosts(); err != nil {
		return err
	}
	if !strings.Contains(oo.email, "@") || strings.ContainsAny(oo.email, " \t") {
		return fmt.Errorf("e-mail %q is not an address (--email)", oo.email)
	}
	if strings.TrimSpace(oo.name) == "" {
		return errors.New("the store name is required")
	}
	db, err := oo.chooseDatabase(ctx, o, run)
	if err != nil {
		return err
	}
	// New secrets for a running installation would lock its services out of their data.
	if running {
		for _, name := range secretFiles(db == "postgres-statefulset") {
			if _, err := os.Stat(filepath.Join(overlay, name)); err != nil {
				return fmt.Errorf("zero-7 runs in namespace %s already, but %s lacks %s of it: run setup in the folder "+
					"of the first setup (--dir), or remove the installation with openshift teardown", deploy.Namespace, dir, name)
			}
		}
	}
	appuio := oo.appuio == "yes" || oo.appuio == "auto" && strings.Contains(string(server), "appuio.cloud")
	fmt.Fprintf(stdout, "hosts: %s, %s, %s · database: %s · APPUiO quota: %v\n", oo.shop, oo.api, oo.pos, db, appuio)

	// Only a new or an own working folder: teardown deletes the folder it marks.
	if _, err := os.Stat(filepath.Join(overlay, "setup.env")); err != nil {
		if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
			return fmt.Errorf("%s is not empty and no working folder of openshift setup: give a new folder with --dir", dir)
		}
	}
	if err := writeWorkingCopy(dir); err != nil {
		return err
	}
	// The folder holds secrets: keep them out of a Git repository it may lie in.
	if err := os.WriteFile(filepath.Join(dir, ".gitignore"), []byte("# secrets of zero7ctl openshift setup\n*.env\n"), 0o600); err != nil {
		return err
	}
	secrets, err := ensureSecrets(overlay, db == "postgres-statefulset")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(overlay, "kustomization.yml"), []byte(openshiftKustomization(oo, db, appuio)), 0o600); err != nil {
		return err
	}
	var setup strings.Builder
	for _, kv := range [][2]string{{"STORE_LEGAL_NAME", strings.TrimSpace(oo.name)}, {"STORE_EMAIL", oo.email},
		{"SHOP_HOST", oo.shop}, {"API_HOST", oo.api}, {"POS_HOST", oo.pos}, {"DATABASE", db},
		{"APPUIO", map[bool]string{true: "yes", false: "no"}[appuio]}} {
		line, err := deploy.EnvLine(kv[0], kv[1])
		if err != nil {
			return err
		}
		setup.WriteString(line)
	}
	// Also the marker of the working folder: teardown deletes only a folder with it.
	if err := os.WriteFile(filepath.Join(overlay, "setup.env"), []byte(setup.String()), 0o600); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> manifests and secrets written to", dir)

	if err := ensureNamespace(ctx, o, run, stdout); err != nil {
		return err
	}
	o.root = dir
	if o.timeout == 0 {
		o.timeout = 15 * time.Minute
		if appuio {
			// The peak of a release is above the small quota: rolling updates wait for room.
			o.timeout = 30 * time.Minute
		}
	}
	if err := runDeploy(ctx, o, "openshift", stdout, stderr); err != nil {
		return err
	}
	// The password goes to the API host only when the cluster's router gave it to this installation.
	if err := routeAdmitted(ctx, o, run, "zero7-api", oo.api); err != nil {
		return err
	}
	apiURL := "https://" + oo.api
	if err := clusterSeed(ctx, o, run, apiURL, "superadmin", secrets["SUPERADMIN_PASSWORD"], oo.sample, stdout, stderr); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Shop:      https://%s\nTill:      https://%s\nDashboard: https://%s/dashboard/\n", oo.shop, oo.pos, oo.api)
	fmt.Fprintf(stdout, "superadmin password: SUPERADMIN_PASSWORD in %s (keep the folder: it holds the secrets)\n",
		filepath.Join(overlay, "secrets.env"))
	return nil
}

// routeAdmitted waits until the router has admitted the Route: a host claimed by another
// namespace first stays with that one.
func routeAdmitted(ctx context.Context, o *options, run deploy.Runner, name, host string) error {
	var status string
	for i := 0; i < 40; i++ {
		out, err := kube(ctx, o, run, "get", "route", name, "-n", deploy.Namespace, "-o",
			`jsonpath={range .status.ingress[*]}{.host}={.conditions[?(@.type=="Admitted")].status}{"\n"}{end}`)
		status = strings.TrimSpace(string(out))
		lines := strings.Fields(status)
		if err == nil && len(lines) > 0 && !slices.ContainsFunc(lines, func(l string) bool { return l != host+"=True" }) {
			return nil
		}
		if strings.Contains(status, "=False") {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(waitInterval):
		}
	}
	return fmt.Errorf("route %s is not admitted (%q): another namespace may use its host; choose other hosts", name, status)
}

// hosts derives the three hosts from the domain: zero7-www. etc. on a cluster route domain
// (apps.…), www. etc. on an own domain.
func (oo *openshiftOptions) hosts() error {
	d := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(oo.domain), "."))
	prefix := ""
	if strings.HasPrefix(d, "apps.") {
		prefix = "zero7-"
	}
	for _, h := range []struct {
		v    *string
		name string
	}{{&oo.shop, "www"}, {&oo.api, "api"}, {&oo.pos, "kasse"}} {
		if *h.v == "" {
			if d == "" {
				return errors.New("give --domain (or --shop-host, --api-host and --pos-host)")
			}
			*h.v = prefix + h.name + "." + d
		}
		*h.v = strings.ToLower(*h.v)
		if !hostPattern.MatchString(*h.v) || !strings.Contains(*h.v, ".") {
			return fmt.Errorf("%q is not a host name", *h.v)
		}
	}
	return nil
}

func (oo *openshiftOptions) chooseDatabase(ctx context.Context, o *options, run deploy.Runner) (string, error) {
	switch oo.database {
	case "cloudnative-pg", "postgres-statefulset":
		return oo.database, nil
	case "auto":
		if _, err := kube(ctx, o, run, "get", "crd", "clusters.postgresql.cnpg.io", "-o", "name"); err == nil {
			return "cloudnative-pg", nil
		}
		return "postgres-statefulset", nil
	}
	return "", fmt.Errorf("--database %q: auto, cloudnative-pg or postgres-statefulset", oo.database)
}

// writeWorkingCopy puts the manifests of this release (or of the repository checkout) into dir.
func writeWorkingCopy(dir string) error {
	if bundleAvailable() {
		return bundle.InstallTree(dir, "kubernetes")
	}
	repo, err := repoRoot(&options{})
	if err != nil {
		return fmt.Errorf("development build: run it inside the repository (%w)", err)
	}
	src, err := os.OpenRoot(repo)
	if err != nil {
		return err
	}
	defer src.Close()
	return fs.WalkDir(src.FS(), "kubernetes", func(name string, d fs.DirEntry, err error) error {
		if err != nil || !d.Type().IsRegular() || !bundle.Bundled(name) {
			return err
		}
		data, err := src.ReadFile(name)
		if err != nil {
			return err
		}
		dst := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
			return err
		}
		return os.WriteFile(dst, data, 0o600) //nolint:gosec // G703: below the working folder
	})
}

// secretKeys are the keys of the secret files of the openshift overlay.
var secretKeys = map[string][]string{
	"secrets.env":      {"DB_PASSWORD", "COOKIE_SECRET", "SUPERADMIN_PASSWORD", "NATS_PASSWORD"},
	"inventory.env":    {"DB_PASSWORD", "NATS_PASSWORD"},
	"notification.env": {"DB_PASSWORD", "NATS_PASSWORD"},
	"pos.env":          {"DB_PASSWORD", "NATS_PASSWORD"},
	"s3.env":           {"S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"},
	"smtp.env":         {"SMTP_PASSWORD"},
	"db-admin.env":     {"DB_ADMIN_PASSWORD"},
}

// secretFiles lists the secret files of the overlay (db-admin.env with postgres-statefulset).
func secretFiles(dbAdmin bool) []string {
	names := []string{"secrets.env", "inventory.env", "notification.env", "pos.env", "s3.env", "smtp.env"}
	if dbAdmin {
		names = append(names, "db-admin.env")
	}
	return names
}

// ensureSecrets writes the secret files of the overlay once (new random values) and keeps them
// afterwards: they open the data of the installation.
func ensureSecrets(overlay string, dbAdmin bool) (map[string]string, error) {
	nats := func() (string, error) {
		s, err := deploy.Secret(32)
		// nats-server parses the value: it must start with a letter.
		return "n" + s, err
	}
	files := map[string][]string{}
	for _, name := range secretFiles(dbAdmin) {
		files[name] = secretKeys[name]
	}
	for name, keys := range files {
		path := filepath.Join(overlay, name)
		if _, err := os.Stat(path); err == nil {
			if err := deploy.CheckEnvFile(path); err != nil {
				return nil, err
			}
			continue
		}
		var b strings.Builder
		for _, k := range keys {
			v := ""
			var err error
			switch k {
			case "SMTP_PASSWORD":
			case "NATS_PASSWORD":
				v, err = nats()
			case "S3_ACCESS_KEY_ID":
				v, err = deploy.Secret(32)
				// An access key id of letters and digits (like the cloud providers').
				v = "z7" + strings.NewReplacer("-", "", "_", "").Replace(v)[:20]
			default:
				v, err = deploy.Secret(48)
			}
			if err != nil {
				return nil, err
			}
			fmt.Fprintf(&b, "%s=%s\n", k, v)
		}
		if err := deploy.WriteEnv(path, []byte(b.String())); err != nil {
			return nil, err
		}
	}
	return deploy.ReadEnv(filepath.Join(overlay, "secrets.env"))
}

// openshiftKustomization is the overlay for the answers of openshift setup.
func openshiftKustomization(oo *openshiftOptions, db string, appuio bool) string {
	q := func(s string) string {
		b, _ := json.Marshal(s)
		return string(b)
	}
	var b strings.Builder
	b.WriteString(`# Written by zero7ctl openshift setup: run it again to change the answers (setup.env).
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization

resources:
  - ../../base

components:
  - ../../components/` + db + `
  - ../../components/seaweedfs
  - ../../components/s3-keys
  - ../../components/openshift
`)
	if appuio {
		b.WriteString("  - ../../components/appuio\n  - ../../components/small-quota\n")
	}
	b.WriteString(`
generatorOptions:
  labels:
    app.kubernetes.io/part-of: zero7
secretGenerator:
`)
	secrets := [][2]string{{"zero7-api-secrets", "secrets.env"}, {"zero7-inventory-secrets", "inventory.env"},
		{"zero7-notification-secrets", "notification.env"}, {"zero7-smtp", "smtp.env"}, {"zero7-pos-secrets", "pos.env"},
		{"zero7-s3-credentials", "s3.env"}}
	if db == "postgres-statefulset" {
		secrets = append(secrets, [2]string{"zero7-db-admin", "db-admin.env"})
	}
	for _, s := range secrets {
		fmt.Fprintf(&b, "  - name: %s\n    namespace: %s\n    envs: [%s]\n    options: { disableNameSuffixHash: true }\n",
			s[0], deploy.Namespace, s[1])
	}
	shop, api, pos := "https://"+oo.shop, "https://"+oo.api, "https://"+oo.pos
	fmt.Fprintf(&b, `
patches:
  - target: { kind: ConfigMap, name: zero7-api }
    patch: |-
      - { op: replace, path: /data/PUBLIC_API_URL, value: %s }
      - { op: replace, path: /data/SHOP_URL, value: %s }
      - { op: replace, path: /data/ASSET_URL_PREFIX, value: %s }
      - { op: replace, path: /data/CORS_ORIGINS, value: %s }
      - { op: replace, path: /data/EMAIL_DISABLED, value: 'true' }
      - { op: replace, path: /data/PAYMENT_DEMO, value: 'true' }
  - target: { kind: Route, name: zero7-shop }
    patch: |-
      - { op: replace, path: /spec/host, value: %s }
  - target: { kind: Route, name: 'zero7-((inventory|pos-service)-)?api' }
    patch: |-
      - { op: replace, path: /spec/host, value: %s }
  - target: { kind: Route, name: 'zero7-pos-app(-admin-api)?|zero7-(inventory|pos-service)-pos' }
    patch: |-
      - { op: replace, path: /spec/host, value: %s }
  - target: { kind: ConfigMap, name: zero7-pos }
    patch: |-
      - { op: replace, path: /data/POS_PUBLIC_URL, value: %s }
  - target: { kind: ConfigMap, name: zero7-shop }
    patch: |-
      - { op: replace, path: /data/NEXT_PUBLIC_SITE_URL, value: %s }
      - { op: replace, path: /data/NEXT_PUBLIC_VENDURE_API_URL, value: %s }
      - { op: replace, path: /data/ASSET_HOST, value: %s }
      - { op: replace, path: /data/STORE_LEGAL_NAME, value: %s }
      - { op: replace, path: /data/STORE_EMAIL, value: %s }
`, q(api), q(shop), q(api+"/assets/"), q(shop+","+pos), q(oo.shop), q(oo.api), q(oo.pos), q(pos), q(shop),
		q(api+"/shop-api"), q(oo.api), q(strings.TrimSpace(oo.name)), q(oo.email))
	if db == "cloudnative-pg" {
		b.WriteString(`  # CloudNativePG from OperatorHub runs in openshift-operators, not cnpg-system.
  - target: { kind: NetworkPolicy, name: allow-db }
    patch: |-
      - op: replace
        path: /spec/ingress/2/from/0/namespaceSelector/matchLabels
        value:
          kubernetes.io/metadata.name: openshift-operators
`)
	}
	return b.String()
}

// ensureNamespace creates the namespace with create (APPUiO refuses server-side apply of a
// namespace) and waits until the rights in it arrive.
func ensureNamespace(ctx context.Context, o *options, run deploy.Runner, stdout io.Writer) error {
	if _, err := kube(ctx, o, run, "get", "namespace", deploy.Namespace, "-o", "name"); err != nil {
		fmt.Fprintln(stdout, "-> creating namespace", deploy.Namespace)
		if out, err := kube(ctx, o, run, "create", "namespace", deploy.Namespace); err != nil {
			return fmt.Errorf("create namespace %s: %w %s", deploy.Namespace, err, out)
		}
	}
	deadline := time.Now().Add(3 * time.Minute)
	for {
		out, err := kube(ctx, o, run, "auth", "can-i", "create", "deployments", "-n", deploy.Namespace)
		if err == nil && strings.TrimSpace(string(out)) == "yes" {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("no rights in namespace %s after 3 minutes", deploy.Namespace)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(waitInterval):
		}
	}
}

func runOpenShiftTeardown(ctx context.Context, o *options, oo *openshiftOptions, in *bufio.Reader, ask bool, stdout, stderr io.Writer) error {
	run := runner(stderr)
	dir, err := filepath.Abs(oo.dir)
	if err != nil {
		return err
	}
	server, err := kube(ctx, o, run, "whoami", "--show-server")
	if err != nil {
		return fmt.Errorf("not signed in to a cluster: oc login first (%w)", err)
	}
	if ask {
		fmt.Fprintf(stdout, "This deletes the namespace %s on %s with all data (orders, products, receipts)\nand the folder %s with its secrets.\n",
			deploy.Namespace, strings.TrimSpace(string(server)), dir)
		answer, err := askLine(ctx, in, stdout, "Type delete to go on")
		if err != nil {
			return err
		}
		if answer != "delete" {
			return errors.New("nothing deleted")
		}
	}
	if out, err := kube(ctx, o, run, "delete", "namespace", deploy.Namespace, "--wait=false", "--ignore-not-found"); err != nil {
		return fmt.Errorf("delete namespace %s: %w %s", deploy.Namespace, err, out)
	}
	fmt.Fprintln(stdout, "-> namespace", deploy.Namespace, "is being deleted")
	// No watch. On OpenShift a project's rights go with it (get namespace is then forbidden):
	// gone is "not found", or no longer in the list of the user's projects.
	deadline := time.Now().Add(10 * time.Minute)
	for {
		out, err := kube(ctx, o, run, "get", "namespace", deploy.Namespace, "--ignore-not-found", "-o", "name")
		if err == nil && strings.TrimSpace(string(out)) == "" {
			break
		}
		if err != nil {
			if projects, perr := kube(ctx, o, run, "get", "projects", "-o", "name"); perr == nil &&
				!slices.Contains(strings.Fields(string(projects)), "project.project.openshift.io/"+deploy.Namespace) {
				break
			}
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("namespace %s is still terminating after 10 minutes: the folder %s stays; run teardown again later",
				deploy.Namespace, dir)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(waitInterval):
		}
	}
	fmt.Fprintln(stdout, "-> namespace removed")
	if _, err := os.Stat(dir); err != nil {
		return nil
	}
	if _, err := os.Stat(filepath.Join(dir, overlayDir, "setup.env")); err != nil {
		fmt.Fprintln(stdout, "folder kept (not a working folder of openshift setup):", dir)
		return nil
	}
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> folder removed:", dir)
	return nil
}

// clusterSeed loads the base data in the api pod and, with sample, the sample stock through the API.
func clusterSeed(ctx context.Context, o *options, run deploy.Runner, apiURL, user, password string, sample bool, stdout, stderr io.Writer) error {
	fmt.Fprintln(stdout, "-> base data (populate)")
	if err := populateIn(ctx, run, o.kubectl, o.context); err != nil {
		return err
	}
	if !sample {
		return nil
	}
	if password == "" {
		return fmt.Errorf("set %s to the password of %s", passwordEnv, user)
	}
	c := &stock.Client{APIURL: apiURL, HTTP: &http.Client{Transport: httpx.Transport("", false), Timeout: time.Minute,
		CheckRedirect: stock.NoRedirects}, Interval: 100 * time.Millisecond}
	if err := stock.CheckURL(apiURL); err != nil {
		return err
	}
	// The routes may need a moment after the rollout.
	var err error
	for i := 0; i < 20; i++ {
		if err = c.Login(ctx, user, password); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(waitInterval):
		}
	}
	if err != nil {
		return err
	}
	defer c.Logout(context.WithoutCancel(ctx))
	return importSample(ctx, c, stdout, stderr)
}

// importSample imports the fictional sample stock and releases it to the shop.
func importSample(ctx context.Context, c *stock.Client, stdout, stderr io.Writer) error {
	rows, err := stock.SampleRows()
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> sample stock")
	sum, err := stock.Import(ctx, c, rows, stock.ImportOptions{Reference: "opening-stock:sample", Log: stderr})
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "   %d products created, %d variants already there; opening stock: %d imported, %d skipped\n",
		sum.Products, sum.Existing, sum.Imported, sum.Skipped)
	skus := make([]string, 0, len(rows))
	for _, r := range rows {
		skus = append(skus, r.GTIN)
	}
	n, err := stock.Release(ctx, c, skus)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "-> %d sample products released to the shop (search index updates within a minute)\n", n)
	return nil
}

// newSeedCmd: base data (and sample stock) of a Kubernetes or OpenShift installation.
func newSeedCmd(o *options, stdout, stderr io.Writer) *cobra.Command {
	var sample bool
	var kubectl, kubeContext, apiURL, user string
	cmd := &cobra.Command{
		Use:   "seed <aws|azure|gcp|openshift>",
		Short: "Load the base data in the cluster; --sample also the fictional sample stock (demo installations)",
		Long: "Runs populate in the api pod (idempotent) with kubectl or oc. With --sample it imports the sample\n" +
			"stock through --api-url and releases it to the shop, signed in as --user with the password from\n" +
			passwordEnv + ".",
		Args: cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			if _, err := deploy.ParseTarget(args[0]); err != nil || args[0] == string(deploy.Compose) {
				return errors.New("seed a compose stack with zero7ctl compose seed")
			}
			if sample && apiURL == "" {
				return errors.New("--sample needs --api-url")
			}
			o.kubectl, o.context = kubectl, kubeContext
			return clusterSeed(c.Context(), o, runner(stderr), apiURL, user, os.Getenv(passwordEnv), sample, stdout, stderr)
		},
	}
	f := cmd.Flags()
	f.BoolVar(&sample, "sample", false, "also import and release the fictional sample stock")
	f.StringVar(&apiURL, "api-url", "", "API base URL, e.g. https://api.example.ch (for --sample)")
	f.StringVar(&user, "user", "superadmin", "staff user for --sample")
	f.StringVar(&kubectl, "kubectl", "kubectl", "kubectl or oc binary")
	f.StringVar(&kubeContext, "context", "", "kubeconfig context (default: current)")
	return cmd
}
