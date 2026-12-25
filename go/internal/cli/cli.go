// Package cli implements the zero7ctl commands.
package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/httpx"
	"github.com/benascode/zero-7/go/internal/loadtest"
	"github.com/benascode/zero-7/go/internal/stock"
)

// Version and Commit are set at build time by the release workflow
// (-ldflags "-X github.com/benascode/zero-7/go/internal/cli.Version=v1.2.3 -X ...cli.Commit=<sha>").
// Commit is the main commit whose signed images the release deploys.
var (
	Version = "dev"
	Commit  = ""
)

type options struct {
	root string
	// cluster is an open cluster connection for runDeploy (azure setup signs in once); nil = connect.
	cluster  cluster
	registry string
	tag      string
	context  string
	docker   string
	pull     string
	envFile  string
	dryRun   bool
	verbose  bool
	// Signature check of the release images (cosign, project key).
	cosign        string
	cosignKey     string
	skipSignature bool
	timeout       time.Duration
	force         bool
	bytes         int
	scale         autoscaleOptions
	load          loadtest.Config
	stock         stockOptions
	st            stackOptions
	upd           updateOptions
}

type stockOptions struct {
	apiURL    string
	user      string
	file      string
	sample    bool
	update    bool
	reference string
	connectTo string
	insecure  bool
	timeout   time.Duration
	rate      float64
	shopLoc   string
	storeLoc  string
}

// passwordEnv holds the staff password for the stock commands (never a flag: flags end
// up in shell history and process lists).
const passwordEnv = "ZERO7_ADMIN_PASSWORD"

type autoscaleOptions struct {
	interval  time.Duration
	downAfter time.Duration
	targetCPU float64
	max       map[string]int
	once      bool
}

// runner is replaced in tests.
var runner = func(stderr io.Writer) deploy.Runner { return deploy.ExecRunner{Stderr: stderr} }

// Main runs zero7ctl as a program: without arguments on a terminal it shows the menu.
func Main(ctx context.Context, stdin io.Reader, stdout, stderr io.Writer, args []string) int {
	in := bufio.NewReader(stdin)
	tty := isTerminal(stdin)
	if len(args) == 0 && tty {
		return runMenu(ctx, in, stdout, stderr)
	}
	return execute(ctx, in, tty, stdout, stderr, args)
}

func execute(ctx context.Context, in *bufio.Reader, interactive bool, stdout, stderr io.Writer, args []string) int {
	cmd := newRoot(in, interactive, stdout, stderr)
	cmd.SetArgs(args)
	if err := cmd.ExecuteContext(ctx); err != nil {
		fmt.Fprintln(stderr, "error:", err)
		return 1
	}
	return 0
}

// isTerminal: input from a person (menu, questions), not from a pipe or file.
var isTerminal = func(r io.Reader) bool {
	f, ok := r.(*os.File)
	if !ok {
		return false
	}
	st, err := f.Stat()
	if err != nil || st.Mode()&os.ModeCharDevice == 0 {
		return false
	}
	if runtime.GOOS == "windows" {
		return true // the console; Windows has no file identity to tell NUL apart
	}
	// The null device is a character device too (zero7ctl < /dev/null, services).
	null, err := os.Stat(os.DevNull)
	return err != nil || !os.SameFile(st, null)
}

func versionString() string {
	if len(Commit) >= 12 {
		return Version + " (" + Commit[:12] + ")"
	}
	return Version
}

func newRoot(in *bufio.Reader, interactive bool, stdout, stderr io.Writer) *cobra.Command {
	// Started by double-click on Windows, zero7ctl shows its menu; cobra would refuse to run.
	cobra.MousetrapHelpText = ""
	o := &options{}
	root := &cobra.Command{
		Use:   "zero7ctl",
		Short: "Render, deploy, scale and load-test zero-7 on Kubernetes, OpenShift and Docker Compose",
		Long: "Render, deploy, scale and load-test zero-7 on Kubernetes, OpenShift and Docker Compose.\n" +
			"Started without arguments on a terminal, it shows a menu for the local stack.",
		Version:       versionString(),
		SilenceUsage:  true,
		SilenceErrors: true,
	}
	root.SetOut(stdout)
	root.SetErr(stderr)
	root.PersistentFlags().BoolVarP(&o.verbose, "verbose", "v", false, "show every step: image digests, compose and cluster commands, their output")
	root.PersistentFlags().StringVar(&o.root, "root", "", "repository or stack root (default: ~/zero7 for release builds, else found from the current directory)")

	signatureFlags := func(c *cobra.Command) {
		c.Flags().StringVar(&o.cosign, "cosign", "", "cosign binary (default: from PATH, else the pinned cosign image through docker)")
		c.Flags().StringVar(&o.cosignKey, "cosign-key", "", "public key for the image signatures (default: the project key built in)")
		c.Flags().BoolVar(&o.skipSignature, "skip-signature-check", false,
			"do not check the image signatures (only for images you built yourself)")
		if c.Flags().Lookup("docker") == nil {
			c.Flags().StringVar(&o.docker, "docker", "docker", "docker binary (runs cosign when it is not installed)")
		}
	}
	release := func(c *cobra.Command) {
		c.Flags().StringVar(&o.tag, "tag", "", "image tag to deploy (git SHA or version; required)")
		c.Flags().StringVar(&o.registry, "registry", deploy.DefaultRegistry, "image registry and path")
		_ = c.MarkFlagRequired("tag")
	}

	deployCmd := &cobra.Command{
		Use:   "deploy <aws|azure|gcp|openshift|compose>",
		Short: "Roll out a release: migrations first, then the apps",
		Args:  cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			return runDeploy(c.Context(), o, args[0], stdout, stderr)
		},
	}
	release(deployCmd)
	deployCmd.Flags().StringVar(&o.context, "context", "", "kubeconfig context (default: current)")
	deployCmd.Flags().StringVar(&o.docker, "docker", "docker", "docker binary (compose target)")
	deployCmd.Flags().StringVar(&o.pull, "pull", "always", "image pull policy of the compose target: always, missing or never")
	deployCmd.Flags().StringVar(&o.envFile, "env-file", "", "settings file of the compose target (default: docker-compose/.env)")
	deployCmd.Flags().DurationVar(&o.timeout, "timeout", 10*time.Minute, "timeout for migrations and rollouts")
	deployCmd.Flags().BoolVar(&o.dryRun, "dry-run", false, "render and print the steps without changing anything")
	signatureFlags(deployCmd)

	var gitopsOut string
	gitopsCmd := &cobra.Command{
		Use:   "gitops <aws|azure|gcp|openshift>",
		Short: "Write a GitOps release (Argo CD or Flux pull it): verified images, phases in rollout order",
		Long: "Checks the image signatures and writes the rendered release, pinned to the verified digests, into\n" +
			"--out (a checkout of the release branch, empty apart from .git). The cluster's Argo CD or Flux applies\n" +
			"it in the order of zero7ctl deploy: namespace, platform, database setup, migrations, apps. The NATS\n" +
			"certificate comes from cert-manager. Nothing needs access to the Kubernetes API from outside.",
		Args: cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			return runGitOps(c.Context(), o, args[0], gitopsOut, stdout, stderr)
		},
	}
	release(gitopsCmd)
	gitopsCmd.Flags().StringVar(&gitopsOut, "out", "", "directory of the release branch checkout (required)")
	_ = gitopsCmd.MarkFlagRequired("out")
	signatureFlags(gitopsCmd)

	renderCmd := &cobra.Command{
		Use:   "render <aws|azure|gcp|openshift>",
		Short: "Print the Kubernetes manifests of a target with the release images",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			t, root, err := targetAndRoot(o, args[0])
			if err != nil {
				return err
			}
			out, err := deploy.Render(filepath.Join(root, "kubernetes"), t,
				deploy.Release{Registry: o.registry, Tag: o.tag})
			if err != nil {
				return err
			}
			// CI renders every target with this command: new objects must carry the label.
			if err := deploy.CheckPartOf(out); err != nil {
				return err
			}
			_, err = stdout.Write(out)
			return err
		},
	}
	release(renderCmd)

	kustomizeCmd := &cobra.Command{
		Use:   "kustomize <dir>",
		Short: "Build a kustomization directory, like kubectl kustomize (built in)",
		Args:  cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			out, err := deploy.Kustomize(args[0])
			if err != nil {
				return err
			}
			_, err = stdout.Write(out)
			return err
		},
	}

	capacityCmd := &cobra.Command{
		Use:   "capacity <aws|azure|gcp|openshift>",
		Short: "Show the resource requests of a target to compare with a namespace quota",
		Long: "Renders the target and adds up the requests of every workload at its autoscaler's minimum and\n" +
			"maximum. The peak includes the extra pods of a rolling update and all jobs: a quota below it\n" +
			"refuses pods when the autoscalers scale out, and a rollout stalls.",
		Args: cobra.ExactArgs(1),
		RunE: func(_ *cobra.Command, args []string) error {
			t, root, err := targetAndRoot(o, args[0])
			if err != nil {
				return err
			}
			out, err := deploy.Render(filepath.Join(root, "kubernetes"), t,
				deploy.Release{Registry: o.registry, Tag: o.tag})
			if err != nil {
				return err
			}
			cp, err := deploy.MeasureCapacity(out)
			if err != nil {
				return err
			}
			return deploy.WriteCapacity(stdout, cp)
		},
	}
	release(capacityCmd)

	certsCmd := &cobra.Command{
		Use:   "certs",
		Short: "Create or renew the TLS certificate of PostgreSQL and NATS in the compose stack (docker-compose/tls)",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			root, err := stackRoot(o)
			if err != nil {
				return err
			}
			dir := filepath.Join(root, "docker-compose", "tls")
			created, err := deploy.RenewServerTLS(filepath.Join(root, "docker-compose"), o.force, time.Now())
			if err != nil {
				return err
			}
			if created {
				fmt.Fprintln(stdout, "written:", dir, "(restart the stack with zero7ctl deploy compose)")
			} else {
				fmt.Fprintln(stdout, "still valid:", dir)
			}
			return nil
		},
	}
	certsCmd.Flags().BoolVar(&o.force, "force", false, "replace valid certificates too")
	composeCmd := &cobra.Command{Use: "compose", Short: "Helpers for the Docker Compose target"}
	autoscaleCmd := &cobra.Command{
		Use:   "autoscale",
		Short: "Scale the stateless compose services to CPU load (run it as a systemd service)",
		Long: "Measures the CPU load of api, shop, worker, inventory, pos and notification and adds or\n" +
			"removes replicas like a HorizontalPodAutoscaler: up at once, down one replica after the load\n" +
			"stayed low. Caddy picks up new replicas by DNS. See docker-compose/zero7-autoscale.service.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			root, err := stackRoot(o)
			if err != nil {
				return err
			}
			a, err := newAutoscaler(o, filepath.Join(root, "docker-compose"), stdout, runner(stderr))
			if err != nil {
				return err
			}
			if o.scale.once {
				if err := a.CheckSettings(); err != nil {
					return err
				}
				return a.Step(c.Context())
			}
			return a.Watch(c.Context())
		},
	}
	autoscaleCmd.Flags().StringVar(&o.docker, "docker", "docker", "docker binary")
	autoscaleCmd.Flags().StringVar(&o.envFile, "env-file", "", "settings file of the compose target (default: docker-compose/.env)")
	autoscaleCmd.Flags().DurationVar(&o.scale.interval, "interval", 30*time.Second, "time between measurements")
	autoscaleCmd.Flags().DurationVar(&o.scale.downAfter, "scale-down-after", 5*time.Minute, "low load needed before removing a replica")
	autoscaleCmd.Flags().Float64Var(&o.scale.targetCPU, "target-cpu", 70, "target load per replica in percent of one CPU core")
	autoscaleCmd.Flags().StringToIntVar(&o.scale.max, "max", nil, "override the maximum replicas, e.g. --max api=6,shop=6")
	autoscaleCmd.Flags().BoolVar(&o.scale.once, "once", false, "measure and scale once, then exit")
	composeCmd.AddCommand(certsCmd, autoscaleCmd)
	composeCmd.AddCommand(newStackCmds(o, in, interactive, stdout, stderr)...)

	secretCmd := &cobra.Command{
		Use:   "secret",
		Short: "Print a random secret (URL-safe base64) for the settings files",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			if o.bytes < 32 || o.bytes > 1024 {
				return fmt.Errorf("--bytes must be between 32 and 1024")
			}
			s, err := deploy.Secret(o.bytes)
			if err != nil {
				return err
			}
			_, err = fmt.Fprintln(stdout, s)
			return err
		},
	}
	secretCmd.Flags().IntVar(&o.bytes, "bytes", 48, "number of random bytes")

	loadCmd := &cobra.Command{
		Use:   "loadtest",
		Short: "Simulate a peak sales day against a running stack and check latency and errors",
		Long: "Visitors arrive at --rate per second (ramped up over --ramp): each opens the shop home page,\n" +
			"searches, opens a product and, with --cart-share, adds it to the cart. The run fails when the\n" +
			"p95 latency, the error rate or the visitor cap is exceeded. Cart visits create active orders:\n" +
			"run it against staging or a local stack, not against production during opening hours.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			stats, err := loadtest.Run(c.Context(), o.load, stderr)
			if stats != nil {
				stats.Report(stdout)
			}
			return err
		},
	}
	lf := loadCmd.Flags()
	lf.StringVar(&o.load.ShopURL, "shop-url", "", "shop base URL, e.g. https://www.example.ch (required)")
	lf.StringVar(&o.load.APIURL, "api-url", "", "API base URL, e.g. https://api.example.ch (required)")
	lf.Float64Var(&o.load.Rate, "rate", 20, "peak arrivals in visitors per second")
	lf.DurationVar(&o.load.Ramp, "ramp", time.Minute, "time to ramp up from 10 % to the peak rate")
	lf.DurationVar(&o.load.Duration, "duration", 5*time.Minute, "total run time including the ramp")
	lf.Float64Var(&o.load.CartShare, "cart-share", 0.15, "part of the visitors that add an item to the cart (0..1)")
	lf.IntVar(&o.load.MaxInFlight, "max-in-flight", 1000, "concurrent visitors; more arrivals count as dropped")
	lf.DurationVar(&o.load.Timeout, "timeout", 10*time.Second, "timeout per request")
	lf.DurationVar(&o.load.P95, "p95", 800*time.Millisecond, "budget for the p95 latency over all requests")
	lf.Float64Var(&o.load.MaxErrorRate, "max-error-rate", 0.01, "budget for failed requests (0..1)")
	lf.StringVar(&o.load.ConnectTo, "connect-to", "", "dial this host:port for every request (keeps the public host names)")
	lf.BoolVar(&o.load.Insecure, "insecure", false, "skip TLS certificate checks (local stacks with their own CA only)")
	_ = loadCmd.MarkFlagRequired("shop-url")
	_ = loadCmd.MarkFlagRequired("api-url")

	root.AddCommand(newAzureCmd(o, in, interactive, stdout, stderr), deployCmd, gitopsCmd, renderCmd, kustomizeCmd, capacityCmd, composeCmd, secretCmd, loadCmd, newStockCmd(o, stdout, stderr), newUserCmd(o, in, interactive, stdout, stderr),
		newOpenShiftCmd(o, in, interactive, stdout, stderr), newSeedCmd(stdout),
		newUpdateCmd(o, stdout, stderr))
	addCompletionInstall(root, stdout)
	return root
}

func newAutoscaler(o *options, dir string, log io.Writer, run deploy.Runner) (*deploy.Autoscaler, error) {
	if o.scale.targetCPU < 10 || o.scale.targetCPU > 400 {
		return nil, fmt.Errorf("--target-cpu must be between 10 and 400")
	}
	if o.scale.interval < 5*time.Second {
		return nil, fmt.Errorf("--interval must be at least 5s")
	}
	rules := slices.Clone(deploy.DefaultScaleRules)
	for svc, n := range o.scale.max {
		i := slices.IndexFunc(rules, func(r deploy.ScaleRule) bool { return r.Service == svc })
		if i < 0 {
			return nil, fmt.Errorf("--max: unknown service %q", svc)
		}
		if n < rules[i].Min || n > 20 {
			return nil, fmt.Errorf("--max %s=%d: must be between %d and 20", svc, n, rules[i].Min)
		}
		rules[i].Max = n
	}
	return &deploy.Autoscaler{Run: run, Docker: o.docker, Dir: dir, EnvFile: o.envFile, Rules: rules,
		TargetCPU: o.scale.targetCPU, ScaleDownAfter: o.scale.downAfter, Interval: o.scale.interval,
		Log: log}, nil
}

func repoRoot(o *options) (string, error) {
	if o.root != "" {
		return filepath.Abs(o.root)
	}
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	return deploy.FindRoot(wd)
}

func targetAndRoot(o *options, name string) (deploy.Target, string, error) {
	t, err := deploy.ParseTarget(name)
	if err != nil {
		return "", "", err
	}
	root, err := repoRoot(o)
	return t, root, err
}

// verifiedRelease checks the image signatures and pins the release to the verified digests.
func verifiedRelease(ctx context.Context, o *options, t deploy.Target, run deploy.Runner, stdout io.Writer) (deploy.Release, error) {
	rel := deploy.Release{Registry: o.registry, Tag: o.tag}
	if o.registry == deploy.LocalRegistry && t != deploy.Compose {
		// A cluster would pull "local/zero7-*" from Docker Hub: unsigned foreign images.
		return rel, fmt.Errorf("--registry %s exists only for the compose target (images built on the host)", deploy.LocalRegistry)
	}
	if o.skipSignature || o.registry == deploy.LocalRegistry {
		// Images of the local registry were built on this host; compose never pulls them.
		fmt.Fprintln(stdout, "-> image signatures not checked")
		return rel, rel.Validate()
	}
	cosign := o.cosign
	if cosign == "" {
		cosign = deploy.FindCosign()
	}
	v := deploy.Verifier{Run: run, Cosign: cosign, Docker: o.docker, KeyFile: o.cosignKey, Log: stdout}
	if o.verbose || o.dryRun {
		v.Detail = stdout
	}
	return v.Verify(ctx, rel)
}

func runGitOps(ctx context.Context, o *options, name, out string, stdout, stderr io.Writer) error {
	t, root, err := targetAndRoot(o, name)
	if err != nil {
		return err
	}
	if t == deploy.Compose {
		return fmt.Errorf("GitOps needs a Kubernetes target")
	}
	run := runner(stderr)
	rel, err := verifiedRelease(ctx, o, t, run, stdout)
	if err != nil {
		return err
	}
	k8sDir := filepath.Join(root, "kubernetes")
	manifests, err := deploy.RenderWith(k8sDir, t, rel, deploy.GitOpsComponent)
	if err != nil {
		return err
	}
	// The database of the postgres-statefulset component needs its certificate from cert-manager.
	if withDB, err := deploy.HasDatabaseStatefulSet(manifests); err != nil {
		return err
	} else if withDB {
		if manifests, err = deploy.RenderWith(k8sDir, t, rel,
			deploy.GitOpsComponent, deploy.DBGitOpsComponent); err != nil {
			return err
		}
	}
	files, err := deploy.GitOps(manifests, t, rel)
	if err != nil {
		return err
	}
	if err := deploy.WriteGitOps(out, files); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "done: GitOps release %s @ %s written to %s\n", t, rel.Tag, out)
	return nil
}

func runDeploy(ctx context.Context, o *options, name string, stdout, stderr io.Writer) error {
	t, err := deploy.ParseTarget(name)
	if err != nil {
		return err
	}
	// Release builds keep the compose stack in ~/zero7, without a repository checkout.
	root, err := repoRoot(o)
	if t == deploy.Compose {
		root, err = stackRoot(o)
	}
	if err != nil {
		return err
	}
	run := runner(stderr)
	// Read-only, so also with --dry-run.
	rel, err := verifiedRelease(ctx, o, t, run, stdout)
	if err != nil {
		return err
	}
	if o.dryRun {
		run = deploy.DryRunner{}
	}
	if t == deploy.Compose {
		c := deploy.ComposeStack{Run: run, Docker: o.docker, Dir: filepath.Join(root, "docker-compose"),
			EnvFile: o.envFile, Timeout: o.timeout, Pull: o.pull, Log: stdout, DryRun: o.dryRun, Verbose: o.verbose}
		var oldVolumes []string
		if !o.dryRun {
			if err := checkOwnStack(ctx, c, o.docker); err != nil {
				return err
			}
			// The data of a stack of the old project name moves first, as in compose up.
			if oldVolumes, err = migrateLegacyProject(ctx, c, o.docker, stdout); err != nil {
				return err
			}
		}
		if err := c.Deploy(ctx, rel); err != nil {
			if len(oldVolumes) > 0 {
				fmt.Fprintln(stdout, "the old volumes are kept:", strings.Join(oldVolumes, " "))
			}
			return err
		}
		removeVolumes(ctx, c.Run, o.docker, oldVolumes, stdout)
		fmt.Fprintf(stdout, "done: compose @ %s\n", rel.Tag)
		return nil
	}

	manifests, err := deploy.Render(filepath.Join(root, "kubernetes"), t, rel)
	if err != nil {
		return err
	}
	phases, err := deploy.Split(manifests)
	if err != nil {
		return err
	}
	var cl deploy.Cluster = deploy.DryCluster{}
	switch {
	case o.dryRun:
	case o.cluster != nil:
		cl = o.cluster
	default:
		if cl, err = connect(string(t), o.context); err != nil {
			return err
		}
	}
	k := deploy.Kubernetes{Cluster: cl,
		MigrationTimeout: o.timeout, RolloutTimeout: o.timeout, Log: stdout}
	if err := k.Apply(ctx, phases); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "done: %s @ %s\n", t, rel.Tag)
	return nil
}

func newStockCmd(o *options, stdout, stderr io.Writer) *cobra.Command {
	so := &o.stock
	cmd := &cobra.Command{
		Use:   "stock",
		Short: "Move existing stock into zero-7 (stock file import and export)",
		Long: "The stock file is CSV with one row per variant (columns: " + strings.Join(stock.Columns, ", ") + ").\n" +
			"Both commands sign in as a staff user; the password is read from " + passwordEnv + ".",
	}
	connection := func(c *cobra.Command) {
		f := c.Flags()
		f.StringVar(&so.apiURL, "api-url", "", "API base URL, e.g. https://api.example.ch (required)")
		f.StringVar(&so.user, "user", "superadmin", "staff user name")
		f.StringVar(&so.connectTo, "connect-to", "", "dial this host:port for every request (keeps the public host names)")
		f.BoolVar(&so.insecure, "insecure", false, "skip TLS certificate checks (local stacks with their own CA only)")
		f.DurationVar(&so.timeout, "timeout", time.Minute, "timeout per request")
		f.Float64Var(&so.rate, "rate", 10, "maximum requests per second (below the gateway limits per client address; 0: no limit)")
		_ = c.MarkFlagRequired("api-url")
	}

	importCmd := &cobra.Command{
		Use:   "import",
		Short: "Create missing products and book the opening stock from a stock file",
		Long: "Rows are matched by GTIN. Missing variants are created through the quick capture (drafts\n" +
			"in the default channel; the shop shows them after release). Opening stock is booked only for\n" +
			"variants without any stock booking, so repeating an import changes nothing. With --update,\n" +
			"name, facets (category, brand, age group, gender, season), price and VAT of existing variants\n" +
			"follow the file too (in every channel; other facets stay). Needs ManageStocktake, plus\n" +
			"ManagePurchasing for purchase prices, minimum stock and supplier, plus UpdateCatalog for --update.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			if so.sample == (so.file != "") {
				return errors.New("give either --file or --sample")
			}
			rows, err := readStockRows(so)
			if err != nil {
				return err
			}
			ref := so.reference
			if ref == "" {
				ref = "opening-stock"
				if so.sample {
					ref = "opening-stock:sample"
				}
			}
			client, err := stockClient(c.Context(), so)
			if err != nil {
				return err
			}
			defer client.Logout(context.WithoutCancel(c.Context()))
			sum, err := stock.Import(c.Context(), client, rows, stock.ImportOptions{Reference: ref, DryRun: o.dryRun,
				Update: so.update, Log: stderr})
			prefix := ""
			if o.dryRun {
				prefix = "dry run, would create: "
			}
			updated := ""
			if so.update {
				updated = fmt.Sprintf(" (%d with changed master data)", sum.Updated)
			}
			fmt.Fprintf(stdout, "%s%d products, %d variants created; %d variants already there%s; opening stock: %d imported, %d skipped (already booked)\n",
				prefix, sum.Products, sum.Variants, sum.Existing, updated, sum.Imported, sum.Skipped)
			return err
		},
	}
	connection(importCmd)
	importCmd.Flags().StringVar(&so.file, "file", "", "stock file (CSV)")
	importCmd.Flags().BoolVar(&so.sample, "sample", false, "import the built-in fictional sample stock (demo and test installations)")
	importCmd.Flags().StringVar(&so.reference, "reference", "", "reference of the bookings (default opening-stock)")
	importCmd.Flags().BoolVar(&o.dryRun, "dry-run", false, "check the file against the catalogue without changing anything")
	importCmd.Flags().BoolVar(&so.update, "update", false, "also update name, facets, price and VAT of existing variants")

	exportCmd := &cobra.Command{
		Use:   "export",
		Short: "Write the catalogue and stock of the commerce core as a stock file (cutover)",
		Long: "For installations from before the inventory service: run it after the upgrade and before\n" +
			"anything is sold, check the file, then run stock import with it. Stock reserved for open\n" +
			"orders is left out; variants without a valid GTIN are skipped with a warning.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			client, err := stockClient(c.Context(), so)
			if err != nil {
				return err
			}
			defer client.Logout(context.WithoutCancel(c.Context()))
			rows, err := stock.Export(c.Context(), client, stock.ExportOptions{ShopLocation: so.shopLoc, StoreroomLocation: so.storeLoc, Log: stderr})
			if err != nil {
				return err
			}
			out := stdout
			if so.file != "" {
				f, err := os.OpenFile(so.file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
				if err != nil {
					return err
				}
				defer func() { _ = f.Close() }()
				out = f
			}
			if err := stock.Write(out, rows); err != nil {
				return err
			}
			fmt.Fprintf(stderr, "exported %d variants\n", len(rows))
			return nil
		},
	}
	connection(exportCmd)
	exportCmd.Flags().StringVar(&so.file, "file", "", "write to this new file instead of stdout")
	exportCmd.Flags().StringVar(&so.shopLoc, "shop-location", "Laden", "Vendure stock location of the sales floor")
	exportCmd.Flags().StringVar(&so.storeLoc, "storeroom-location", "Lager", "Vendure stock location of the storeroom")

	cmd.AddCommand(importCmd, exportCmd)
	return cmd
}

func readStockRows(so *stockOptions) ([]stock.Row, error) {
	if so.sample {
		return stock.SampleRows()
	}
	f, err := os.Open(so.file)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	return stock.Read(f)
}

func stockClient(ctx context.Context, so *stockOptions) (*stock.Client, error) {
	if err := stock.CheckURL(so.apiURL); err != nil {
		return nil, err
	}
	// 0 (no limit) or 0.001 to 1e9: outside, the interval would not fit a time.Duration or
	// round to no limit at all.
	if math.IsNaN(so.rate) || so.rate < 0 || (so.rate > 0 && so.rate < 0.001) || so.rate > 1e9 {
		return nil, errors.New("--rate must be 0 (no limit) or between 0.001 and 1e9 requests per second")
	}
	password := os.Getenv(passwordEnv)
	if password == "" {
		return nil, fmt.Errorf("set %s to the password of %s", passwordEnv, so.user)
	}
	c := &stock.Client{APIURL: so.apiURL, HTTP: &http.Client{Transport: httpx.Transport(so.connectTo, so.insecure),
		Timeout: so.timeout, CheckRedirect: stock.NoRedirects}}
	if so.rate > 0 {
		c.Interval = time.Duration(float64(time.Second) / so.rate)
	}
	if err := c.Login(ctx, so.user, password); err != nil {
		return nil, err
	}
	return c, nil
}
