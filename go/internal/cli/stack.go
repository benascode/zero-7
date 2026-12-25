package cli

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/bundle"
	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/httpx"
	"github.com/benascode/zero-7/go/internal/stock"
)

// homeEnv overrides the stack directory of release builds (default ~/zero7).
const homeEnv = "ZERO7_HOME"

// Replaced in tests.
var (
	bundleAvailable = bundle.Available
	installBundle   = bundle.Install
	// stream runs a command with its output on the terminal (logs, status, populate).
	stream = func(ctx context.Context, c deploy.Cmd, stdout, stderr io.Writer) error {
		cmd := exec.CommandContext(ctx, c.Name, c.Args...)
		cmd.Stdout, cmd.Stderr = stdout, stderr
		if len(c.Env) > 0 {
			cmd.Env = append(os.Environ(), c.Env...)
		}
		if err := cmd.Run(); err != nil {
			return fmt.Errorf("%s: %w", c.Name, err)
		}
		return nil
	}
)

type stackOptions struct {
	domain        string
	name          string
	email         string
	yes           bool
	demoPayment   bool
	adopt         string
	deleteOldData bool
	sample        bool
	follow        bool
	tail          int
	seedNext      bool // setup: seed runs right after up
}

// stackRoot is the directory that holds docker-compose/: --root, else for release builds
// ZERO7_HOME, the stack compose init remembered (or the old place ~/zero7), else the
// repository around the current directory.
func stackRoot(o *options) (string, error) { return findStackRoot(o, false) }

// findStackRoot: forInit also accepts a new stack in ./zero7 of the current directory.
func findStackRoot(o *options, forInit bool) (string, error) {
	if o.root != "" {
		return filepath.Abs(o.root)
	}
	if bundleAvailable() {
		return releaseStackRoot(forInit)
	}
	return repoRoot(o)
}

func composeStack(o *options, stderr io.Writer) (deploy.ComposeStack, error) {
	root, err := stackRoot(o)
	if err != nil {
		return deploy.ComposeStack{}, err
	}
	return deploy.ComposeStack{Run: runner(stderr), Docker: o.docker, Dir: filepath.Join(root, "docker-compose"),
		EnvFile: o.envFile, Timeout: o.timeout, Pull: o.pull, Log: io.Discard}, nil
}

// settings reads the settings file of a stack that compose init has set up.
func settings(s deploy.ComposeStack) (map[string]string, error) {
	if _, err := os.Stat(s.EnvPath()); errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("no settings in %s: run zero7ctl compose init first", s.EnvPath())
	}
	// Private to its owner before anything reads the secrets.
	if err := deploy.CheckEnvFile(s.EnvPath()); err != nil {
		return nil, err
	}
	env, err := deploy.ReadEnv(s.EnvPath())
	if err != nil {
		return nil, err
	}
	for _, k := range []string{"SHOP_HOST", "API_HOST", "POS_HOST"} {
		if env[k] == "" {
			return nil, fmt.Errorf("%s is not set in %s", k, s.EnvPath())
		}
	}
	return env, nil
}

// manage is a compose command that does not deploy (status, logs, down). Stacks deployed with
// zero7ctl deploy compose may have no ZERO7_TAG in the settings file; compose needs a value.
func manage(s deploy.ComposeStack, env map[string]string, args ...string) deploy.Cmd {
	c := s.Command(args...)
	if env["ZERO7_TAG"] == "" {
		c.Env = []string{"ZERO7_TAG=unknown"}
	}
	return c
}

func newStackCmds(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) []*cobra.Command {
	st := &o.st
	stackFlags := func(c *cobra.Command) {
		c.Flags().StringVar(&o.docker, "docker", "docker", "docker binary")
		c.Flags().StringVar(&o.envFile, "env-file", "", "settings file (default: docker-compose/.env of the stack)")
	}
	initFlags := func(c *cobra.Command) {
		c.Flags().StringVar(&st.domain, "domain", "localhost", "domain of the hosts www., api. and kasse. (localhost: this computer only)")
		c.Flags().StringVar(&st.name, "name", "Demo Store", "legal name of the store (imprint, receipts)")
		c.Flags().StringVar(&st.email, "email", "shop@example.com", "e-mail address of the store (Let's Encrypt contact for a real domain)")
		c.Flags().BoolVar(&st.demoPayment, "demo-payment", false,
			"orders are paid at once without a payment provider (default: on for localhost only)")
		c.Flags().BoolVarP(&st.yes, "yes", "y", false, "take the flags as they are, ask nothing")
		c.Flags().StringVar(&st.adopt, "adopt", "", "take over the settings file of an existing stack (keeps its data)")
		c.Flags().BoolVar(&st.deleteOldData, "delete-old-data", false,
			"delete the data of an existing zero-7 stack on this computer (Docker volumes) and start empty")
	}
	sampleFlag := func(c *cobra.Command) {
		c.Flags().BoolVar(&st.sample, "sample", false, "also import the fictional sample stock (default: on for localhost only)")
	}
	upFlags := func(c *cobra.Command) {
		c.Flags().StringVar(&o.tag, "tag", "", "image tag to deploy (default: the release of this zero7ctl)")
		c.Flags().StringVar(&o.registry, "registry", deploy.DefaultRegistry, "image registry and path")
		c.Flags().StringVar(&o.pull, "pull", "always", "image pull policy: always, missing or never")
		c.Flags().DurationVar(&o.timeout, "timeout", 10*time.Minute, "timeout for migrations and start")
		c.Flags().StringVar(&o.cosign, "cosign", "", "cosign binary (default: from PATH, else the pinned cosign image through docker)")
		c.Flags().StringVar(&o.cosignKey, "cosign-key", "", "public key for the image signatures (default: the project key built in)")
	}

	setupCmd := &cobra.Command{
		Use:   "setup",
		Short: "First start in one step: init, up and seed",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			// Checked before init, which may delete old data (--delete-old-data).
			if o.tag == "" && Commit == "" {
				return errors.New("--tag is required (development build without a release)")
			}
			if !slices.Contains([]string{"always", "missing", "never"}, o.pull) {
				return fmt.Errorf("invalid pull policy %q (always, missing or never)", o.pull)
			}
			if err := runInit(c, o, in, interactive, stdout, stderr); err != nil {
				return err
			}
			o.st.seedNext = true // no hint to seed: it follows
			if err := runUp(c.Context(), o, stdout, stderr); err != nil {
				return err
			}
			return runSeed(c, o, stdout, stderr)
		},
	}
	initFlags(setupCmd)
	upFlags(setupCmd)
	sampleFlag(setupCmd)
	stackFlags(setupCmd)

	initCmd := &cobra.Command{
		Use:   "init",
		Short: "Write the stack files and a settings file with new secrets (asks for name, e-mail and domain)",
		Long: "Release builds write the stack to ./zero7 of the current folder (or " + homeEnv + ") and remember\n" +
			"it: later commands find it from any folder. Development builds use the repository. An\n" +
			"existing settings file is kept: its secrets protect existing data.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error { return runInit(c, o, in, interactive, stdout, stderr) },
	}
	initFlags(initCmd)
	stackFlags(initCmd)

	upCmd := &cobra.Command{
		Use:   "up",
		Short: "Start or update the stack with the signed images of this release",
		Args:  cobra.NoArgs,
		RunE:  func(c *cobra.Command, _ []string) error { return runUp(c.Context(), o, stdout, stderr) },
	}
	upFlags(upCmd)
	stackFlags(upCmd)

	seedCmd := &cobra.Command{
		Use:   "seed",
		Short: "Load the base data; on localhost also the fictional sample stock, released to the shop",
		Long: "Runs populate (idempotent: base data on an empty database, catalogue structure and roles).\n" +
			"With --sample (default on localhost stacks) it also imports the fictional sample stock and\n" +
			"releases its products to the online shop, signed in as superadmin with the password from the\n" +
			"settings file. Keep real installations free of the sample products.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error { return runSeed(c, o, stdout, stderr) },
	}
	sampleFlag(seedCmd)
	stackFlags(seedCmd)

	openCmd := &cobra.Command{
		Use:   "open",
		Short: "Open shop, till and dashboard in the browser",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			env, err := settings(s)
			if err != nil {
				return err
			}
			for _, u := range stackURLs(env) {
				fmt.Fprintln(stdout, u[0]+":", u[1])
				if err := openBrowser(openURL(u[1])); err != nil {
					return fmt.Errorf("open the browser: %w", err)
				}
			}
			return nil
		},
	}
	stackFlags(openCmd)

	passwordCmd := &cobra.Command{
		Use:   "password",
		Short: "Copy the password of the user superadmin to the clipboard (never printed)",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			env, err := settings(s)
			if err != nil {
				return err
			}
			pw := env["SUPERADMIN_PASSWORD"]
			if pw == "" {
				return fmt.Errorf("SUPERADMIN_PASSWORD is not set in %s", s.EnvPath())
			}
			if err := copyToClipboard(c.Context(), []byte(pw)); err != nil {
				return fmt.Errorf("no clipboard (%w): the password is SUPERADMIN_PASSWORD in %s", err, s.EnvPath())
			}
			fmt.Fprintln(stdout, "password of superadmin copied to the clipboard")
			return nil
		},
	}
	stackFlags(passwordCmd)

	statusCmd := &cobra.Command{
		Use:   "status",
		Short: "Show the containers of the stack",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			env, err := settings(s)
			if err != nil {
				return err
			}
			return stream(c.Context(), manage(s, env, "ps", "--all", "--format", "table {{.Service}}\t{{.State}}\t{{.Status}}"), stdout, stderr)
		},
	}
	stackFlags(statusCmd)

	logsCmd := &cobra.Command{
		Use:   "logs [service...]",
		Short: "Show the logs of the stack or of some services",
		RunE: func(c *cobra.Command, args []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			env, err := settings(s)
			if err != nil {
				return err
			}
			a := []string{"logs", "--tail", fmt.Sprint(st.tail)}
			if st.follow {
				a = append(a, "--follow")
			}
			return stream(c.Context(), manage(s, env, append(a, args...)...), stdout, stderr)
		},
	}
	logsCmd.Flags().BoolVarP(&st.follow, "follow", "f", false, "keep following the logs (Ctrl-C stops)")
	logsCmd.Flags().IntVar(&st.tail, "tail", 100, "lines per container")
	stackFlags(logsCmd)

	downCmd := &cobra.Command{
		Use:   "down",
		Short: "Stop the stack; the data (volumes) and settings are kept",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			s, err := composeStack(o, stderr)
			if err != nil {
				return err
			}
			env, err := settings(s)
			if err != nil {
				return err
			}
			if err := stream(c.Context(), manage(s, env, "down"), stdout, stderr); err != nil {
				return err
			}
			fmt.Fprintln(stdout, "stopped; data and settings kept (start again with zero7ctl compose up)")
			return nil
		},
	}
	stackFlags(downCmd)

	trustCmd := newTrustCmd(o, stdout, stderr)
	stackFlags(trustCmd)

	return append([]*cobra.Command{setupCmd, initCmd, upCmd, seedCmd, openCmd, trustCmd, passwordCmd,
		statusCmd, logsCmd, downCmd, newConfigureCmd(o, in, interactive, stdout, stderr)},
		newLifecycleCmds(o, in, interactive, stdout, stderr)...)
}

var hostPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)

func runInit(c *cobra.Command, o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) error {
	ctx := c.Context()
	st := &o.st
	root, err := findStackRoot(o, true)
	if err != nil {
		return err
	}
	dir := filepath.Join(root, "docker-compose")
	s := deploy.ComposeStack{Run: runner(stderr), Docker: o.docker, Dir: dir, EnvFile: o.envFile}
	env := s.EnvPath()
	// An existing stack keeps its files until compose up has checked the new release.
	if _, err := os.Stat(env); err == nil {
		fmt.Fprintln(stdout, "settings kept:", env)
		return rememberRelease(o, root)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := installStackFiles(root); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(env), 0o755); err != nil { //nolint:gosec // G301: the settings file itself is 0600
		return err
	}
	if st.adopt != "" {
		if err := adoptSettings(st.adopt, env, stdout); err != nil {
			return err
		}
		return rememberRelease(o, root)
	}
	tmpl, err := os.ReadFile(filepath.Join(dir, ".env.example"))
	if err != nil {
		return err
	}
	if interactive && !st.yes {
		fmt.Fprintln(stdout, "New stack in", root, "(Enter keeps the value in brackets)")
		for _, q := range []struct {
			label string
			v     *string
		}{{"Store name", &st.name}, {"Store e-mail", &st.email}, {"Domain (localhost: this computer only)", &st.domain}} {
			if *q.v, err = ask(ctx, in, stdout, q.label, *q.v); err != nil {
				return err
			}
		}
	}
	st.domain = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(st.domain), "."))
	if !hostPattern.MatchString(st.domain) {
		return fmt.Errorf("domain %q is not a host name", st.domain)
	}
	local := deploy.IsLocalHost(st.domain)
	if !strings.Contains(st.email, "@") || strings.ContainsAny(st.email, " \t") {
		return fmt.Errorf("e-mail %q is not an address", st.email)
	}
	if !local && strings.HasSuffix(st.email, "@example.com") {
		return errors.New("a real domain needs a real e-mail address: Let's Encrypt refuses example.com")
	}
	if strings.TrimSpace(st.name) == "" {
		return errors.New("the store name is required")
	}
	demo := local
	if c.Flags().Changed("demo-payment") {
		demo = st.demoPayment
	}
	values := map[string]string{
		"ZERO7_TAG": Commit, "SHOP_HOST": "www." + st.domain, "API_HOST": "api." + st.domain,
		"POS_HOST": "kasse." + st.domain, "ACME_EMAIL": st.email,
		"STORE_LEGAL_NAME": strings.TrimSpace(st.name), "STORE_EMAIL": st.email,
		// No mail server yet: zero7ctl compose configure sets one up.
		"EMAIL_DISABLED": "true", "PAYMENT_DEMO": fmt.Sprint(demo),
	}
	if local {
		// Mailpit of compose.localhost.yml catches every mail (https://mail.localhost).
		for k, v := range localMail {
			values[k] = v
		}
	}
	for _, k := range deploy.GeneratedSecrets {
		if values[k], err = deploy.Secret(48); err != nil {
			return err
		}
	}
	data, err := deploy.FillEnv(tmpl, values)
	if err != nil {
		return err
	}
	// One stack per computer: new secrets would lock out existing data.
	if old, err := projectVolumes(ctx, s.Run, o.docker); err != nil {
		return err
	} else if old != "" {
		if !st.deleteOldData {
			return errors.New("a zero-7 stack with data already exists on this computer (Docker volumes " +
				old + "). Keep it: zero7ctl compose init --adopt <its docker-compose/.env>. " +
				"Start empty: zero7ctl compose init --delete-old-data")
		}
		if interactive && !st.yes {
			answer, err := ask(ctx, in, stdout, "Delete all data of the existing stack? Type delete", "no")
			if err != nil {
				return err
			}
			if answer != "delete" {
				return errors.New("nothing deleted")
			}
		}
		for _, p := range []string{deploy.ComposeProject, deploy.LegacyComposeProject} {
			if _, err := s.Run.Run(ctx, deploy.Cmd{Name: o.docker, Args: []string{"compose", "--project-name",
				p, "down", "--volumes", "--remove-orphans"}}); err != nil {
				return fmt.Errorf("delete the old stack: %w", err)
			}
		}
		// compose only warns about a volume still in use.
		left, err := projectVolumes(ctx, s.Run, o.docker)
		if err != nil {
			return err
		}
		if left != "" {
			return fmt.Errorf("the data of the old stack is still there (%s): stop what uses it and try again", left)
		}
		fmt.Fprintln(stdout, "old stack and its data deleted")
	}
	if err := deploy.WriteEnv(env, data); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "settings written with new secrets:", env)
	if err := rememberRelease(o, root); err != nil {
		return err
	}
	if !local {
		fmt.Fprintf(stdout, "point the DNS names www., api. and kasse.%s to this host (ports 80 and 443)\n", st.domain)
	}
	return nil
}

// projectVolumes lists the Docker volumes of the stack, also those of the old project name
// ("" when there are none).
func projectVolumes(ctx context.Context, run deploy.Runner, docker string) (string, error) {
	var all []string
	for _, p := range []string{deploy.ComposeProject, deploy.LegacyComposeProject} {
		v, err := volumesOf(ctx, run, docker, p)
		if err != nil {
			return "", err
		}
		all = append(all, v...)
	}
	return strings.Join(all, " "), nil
}

// installStackFiles writes the bundle of a release build. A repository checkout keeps its own
// files (a release zero7ctl started there must not overwrite work in progress).
func installStackFiles(root string) error {
	if !bundleAvailable() {
		return nil
	}
	if _, err := os.Stat(filepath.Join(root, ".git")); err == nil {
		return nil
	}
	return installBundle(root)
}

// adoptSettings copies the settings file of an existing stack (its secrets open its data).
func adoptSettings(src, dst string, stdout io.Writer) error {
	if err := deploy.CheckEnvFile(src); err != nil {
		return err
	}
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := deploy.WriteEnv(dst, data); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "settings taken over from %s: %s\n", src, dst)
	return nil
}

// ask reads one answer; Ctrl-C (ctx) ends the wait.
func ask(ctx context.Context, in *bufio.Reader, stdout io.Writer, label, def string) (string, error) {
	if def == "" {
		fmt.Fprintf(stdout, "%s: ", label)
	} else {
		fmt.Fprintf(stdout, "%s [%s]: ", label, def)
	}
	line, err := readLine(ctx, in)
	if err != nil && (!errors.Is(err, io.EOF) || line == "") {
		return "", fmt.Errorf("no answer: %w", err)
	}
	if v := strings.TrimSpace(line); v != "" {
		return v, nil
	}
	return def, nil
}

// readLine reads a line without blocking cancellation: the read goes on in the background
// (the process ends soon after a cancelled prompt).
func readLine(ctx context.Context, in *bufio.Reader) (string, error) {
	type result struct {
		line string
		err  error
	}
	ch := make(chan result, 1)
	go func() {
		l, err := in.ReadString('\n')
		ch <- result{l, err}
	}()
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case r := <-ch:
		return r.line, r.err
	}
}

func runUp(ctx context.Context, o *options, stdout, stderr io.Writer) error {
	s, err := composeStack(o, stderr)
	if err != nil {
		return err
	}
	env, err := settings(s)
	if err != nil {
		return err
	}
	if o.tag == "" {
		o.tag = Commit
	}
	if o.tag == "" {
		return errors.New("--tag is required (development build without a release)")
	}
	if err := checkOwnStack(ctx, s, o.docker); err != nil {
		return err
	}
	// The deployed tag is written into the file afterwards: no links (SetEnvValue refuses them).
	if st, err := os.Lstat(s.EnvPath()); err != nil {
		return err
	} else if !st.Mode().IsRegular() {
		return fmt.Errorf("settings file %s is a link: give the file itself with --env-file", s.EnvPath())
	}
	// Signatures first: a refused release changes no file.
	rel, err := verifiedRelease(ctx, o, deploy.Compose, s.Run, stdout)
	if err != nil {
		return err
	}
	if err := installStackFiles(filepath.Dir(s.Dir)); err != nil {
		return err
	}
	s.Log, s.Verbose = stdout, o.verbose
	oldVolumes, err := migrateLegacyProject(ctx, s, o.docker, stdout)
	if err != nil {
		return err
	}
	// No database volume yet (after the move of an old stack there is one): up starts empty.
	existing, err := volumesOf(ctx, s.Run, o.docker, deploy.ComposeProject)
	if err != nil {
		return err
	}
	emptyDatabase := !slices.Contains(existing, deploy.ComposeProject+"_pgdata")
	if err := s.Deploy(ctx, rel); err != nil {
		if len(oldVolumes) > 0 {
			fmt.Fprintln(stdout, "the old volumes are kept:", strings.Join(oldVolumes, " "))
		}
		return err
	}
	removeVolumes(ctx, s.Run, o.docker, oldVolumes, stdout)
	// compose status, logs and down read the deployed tag from the settings file.
	if err := deploy.SetEnvValue(s.EnvPath(), "ZERO7_TAG", rel.Tag); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "done: compose @ %s\n", rel.Tag)
	for _, u := range stackURLs(env) {
		fmt.Fprintf(stdout, "%-10s %s\n", u[0]+":", u[1])
	}
	if emptyDatabase && !o.st.seedNext {
		fmt.Fprintln(stdout, "New, empty database: load the base data with zero7ctl compose seed")
	}
	if deploy.IsLocalHost(env["API_HOST"]) && (env["SMTP_HOST"] == "" || env["EMAIL_DISABLED"] == "true") {
		fmt.Fprintln(stdout, "Mail is off: zero7ctl compose configure sends the mails of this stack to Mailpit (https://"+localMailHost+")")
	}
	return nil
}

func runSeed(c *cobra.Command, o *options, stdout, stderr io.Writer) error {
	ctx := c.Context()
	s, err := composeStack(o, stderr)
	if err != nil {
		return err
	}
	env, err := settings(s)
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> base data (populate)")
	if err := populate(ctx, s, env, stderr); err != nil {
		return err
	}
	sample := deploy.IsLocalStack(s.EnvPath())
	if c.Flags().Changed("sample") {
		sample = o.st.sample
	}
	if !sample {
		fmt.Fprintln(stdout, "-> no sample stock (real installation; import your own with zero7ctl stock import)")
		return nil
	}
	client, err := seedClient(ctx, s, env)
	if err != nil {
		return err
	}
	defer client.Logout(context.WithoutCancel(ctx))
	return importSample(ctx, client, stdout)
}

// populate loads the base data; Vendure's start-up log is shown only when it fails.
func populate(ctx context.Context, s deploy.ComposeStack, env map[string]string, stderr io.Writer) error {
	c := manage(s, env, "exec", "-T", "api", "/nodejs/bin/node", "dist/scripts/populate.js")
	c.Quiet = true
	out, err := s.Run.Run(ctx, c)
	if err != nil {
		_, _ = stderr.Write(out)
		return fmt.Errorf("populate: %w", err)
	}
	return nil
}

// caddyCA is the root of the CA Caddy issues *.localhost certificates with.
const caddyCA = "/data/caddy/pki/authorities/local/root.crt"

// checkOwnStack refuses when containers of the compose project were set up from another
// directory: one stack per computer, and they belong to another one.
func checkOwnStack(ctx context.Context, s deploy.ComposeStack, docker string) error {
	for _, p := range []string{deploy.ComposeProject, deploy.LegacyComposeProject} {
		out, err := s.Run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"ps", "--all", "--filter",
			"label=com.docker.compose.project=" + p, "--format",
			`{{.Label "com.docker.compose.project.working_dir"}}`}})
		if err != nil {
			return fmt.Errorf("docker: %w (is Docker running?)", err)
		}
		for _, d := range strings.Split(strings.TrimSpace(string(out)), "\n") {
			if d = strings.TrimSpace(d); d != "" && filepath.Clean(d) != filepath.Clean(s.Dir) {
				return fmt.Errorf("the running zero-7 stack belongs to %s: stop it there first (zero7ctl --root %s compose down)",
					d, filepath.Dir(d))
			}
		}
	}
	return nil
}

// readCaddyCA reads the local CA out of the running caddy container.
func readCaddyCA(ctx context.Context, s deploy.ComposeStack, env map[string]string) ([]byte, error) {
	ca, err := s.Run.Run(ctx, manage(s, env, "exec", "-T", "caddy", "cat", caddyCA))
	if err != nil {
		return nil, fmt.Errorf("read the local CA of caddy (is the stack running?): %w", err)
	}
	return ca, nil
}

// seedClient signs in as superadmin. A localhost stack is reached on 127.0.0.1 and trusted
// through Caddy's own CA, read from the running container.
func seedClient(ctx context.Context, s deploy.ComposeStack, env map[string]string) (*stock.Client, error) {
	api := env["API_HOST"]
	t := httpx.Transport("", false)
	if deploy.IsLocalHost(api) {
		t = httpx.Transport("127.0.0.1:443", false)
		ca, err := readCaddyCA(ctx, s, env)
		if err != nil {
			return nil, err
		}
		if err := httpx.TrustOnly(t, ca); err != nil {
			return nil, fmt.Errorf("local CA of caddy: %w", err)
		}
	}
	c := &stock.Client{APIURL: "https://" + api, HTTP: &http.Client{Transport: t, Timeout: time.Minute,
		CheckRedirect: stock.NoRedirects}, Interval: 100 * time.Millisecond}
	if err := c.Login(ctx, "superadmin", env["SUPERADMIN_PASSWORD"]); err != nil {
		return nil, err
	}
	return c, nil
}

func stackURLs(env map[string]string) [][2]string {
	urls := [][2]string{
		{"Shop", "https://" + env["SHOP_HOST"]},
		{"Till", "https://" + env["POS_HOST"]},
		{"Dashboard", "https://" + env["API_HOST"] + "/dashboard/"},
	}
	if env["SMTP_HOST"] == localMail["SMTP_HOST"] && deploy.IsLocalHost(env["API_HOST"]) {
		urls = append(urls, [2]string{"Mail", "https://" + localMailHost})
	}
	return urls
}

// localMail sends the mails of a .localhost stack to its Mailpit (STARTTLS, the stack's CA).
var localMail = map[string]string{"SMTP_HOST": "mailpit", "SMTP_PORT": "1025", "SMTP_USER": "", "SMTP_PASSWORD": "",
	"SMTP_TLS_CA_FILE": "/tls/ca.crt", "EMAIL_DISABLED": "false"}

// localMailHost is the web interface of Mailpit (docker-compose/mailpit.caddy).
const localMailHost = "mail.localhost"

// openBrowser starts the browser and does not wait: xdg-open may run it in the foreground.
var openBrowser = func(c deploy.Cmd) error {
	cmd := exec.Command(c.Name, c.Args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func openURL(u string) deploy.Cmd {
	switch runtime.GOOS {
	case "darwin":
		return deploy.Cmd{Name: "open", Args: []string{u}}
	case "windows":
		return deploy.Cmd{Name: "rundll32", Args: []string{"url.dll,FileProtocolHandler", u}}
	default:
		return deploy.Cmd{Name: "xdg-open", Args: []string{u}}
	}
}

// copyToClipboard hands data to the system clipboard tool; replaced in tests. Output goes to
// the null device: wl-copy and xclip stay in the background and would hold a pipe open.
var copyToClipboard = func(ctx context.Context, data []byte) error {
	name, args, err := clipboard()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdin = bytes.NewReader(data)
	return cmd.Run()
}

func clipboard() (string, []string, error) {
	switch runtime.GOOS {
	case "darwin":
		return "pbcopy", nil, nil
	case "windows":
		return "clip", nil, nil
	}
	if os.Getenv("WAYLAND_DISPLAY") != "" {
		if p, err := exec.LookPath("wl-copy"); err == nil {
			return p, nil, nil
		}
	}
	if p, err := exec.LookPath("xclip"); err == nil && os.Getenv("DISPLAY") != "" {
		return p, []string{"-selection", "clipboard"}, nil
	}
	return "", nil, errors.New("no clipboard tool found")
}
