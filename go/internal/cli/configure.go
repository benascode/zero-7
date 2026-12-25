package cli

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/smtp"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/benascode/zero-7/go/internal/deploy"
)

// Secrets for compose configure without questions (never flags: those end up in shell history).
// Names of environment variables, not credentials.
const (
	smtpPasswordEnv  = "ZERO7_SMTP_PASSWORD"         //nolint:gosec // G101: a variable name
	stripeSecretEnv  = "ZERO7_STRIPE_SECRET_KEY"     //nolint:gosec // G101: a variable name
	stripeWebhookEnv = "ZERO7_STRIPE_WEBHOOK_SECRET" //nolint:gosec // G101: a variable name
)

type configureOptions struct {
	mail, stripe             bool
	smtpHost, smtpUser, from string
	smtpPort                 int
	publishable, location    string
	mailpit, mailOff, noTest bool
	keepDemo                 bool
}

// Replaced in tests.
var (
	// readSecret reads a line without echo on a terminal.
	readSecret = func(ctx context.Context, in *bufio.Reader, stdout io.Writer, label string) (string, error) {
		fmt.Fprintf(stdout, "%s (hidden): ", label)
		if fd := int(os.Stdin.Fd()); term.IsTerminal(fd) {
			b, err := term.ReadPassword(fd)
			fmt.Fprintln(stdout)
			return strings.TrimSpace(string(b)), err
		}
		line, err := readLine(ctx, in)
		if err != nil && (!errors.Is(err, io.EOF) || line == "") {
			return "", fmt.Errorf("no answer: %w", err)
		}
		return strings.TrimSpace(line), nil
	}
	// testSMTP signs in to the mail server and sends a test mail.
	testSMTP = sendTestMail
	// checkStripe asks Stripe whether the secret key works.
	checkStripe = stripeKeyWorks
)

func newConfigureCmd(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) *cobra.Command {
	var co configureOptions
	cmd := &cobra.Command{
		Use:   "configure",
		Short: "Set up outgoing mail (SMTP) and Stripe payments of the stack, then restart it",
		Long: "Asks for the mail server and the Stripe test keys, writes them to the settings file and restarts\n" +
			"the stack. A .localhost stack can send its mail to Mailpit (https://mail.localhost; nothing leaves\n" +
			"the computer). A real mail server gets a test mail to the store's address first. Stripe takes\n" +
			"test keys (sk_test_/pk_test_); live keys are refused while demo payment is on.\n" +
			"Without questions: --mail or --stripe with the flags, secrets from " + smtpPasswordEnv + ",\n" +
			stripeSecretEnv + " and " + stripeWebhookEnv + ".",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			return runConfigure(c.Context(), o, &co, in, interactive, stdout, stderr)
		},
	}
	f := cmd.Flags()
	f.BoolVar(&co.mail, "mail", false, "set up mail (without questions)")
	f.BoolVar(&co.stripe, "stripe", false, "set up Stripe (without questions)")
	f.BoolVar(&co.mailpit, "mailpit", false, "mail to the local Mailpit (.localhost stacks)")
	f.BoolVar(&co.mailOff, "mail-off", false, "send no mail")
	f.StringVar(&co.smtpHost, "smtp-host", "", "mail server (SMTP with STARTTLS or port 465)")
	f.IntVar(&co.smtpPort, "smtp-port", 587, "port of the mail server")
	f.StringVar(&co.smtpUser, "smtp-user", "", "login at the mail server (password from "+smtpPasswordEnv+")")
	f.StringVar(&co.from, "from", "", "sender address (default: the store's e-mail)")
	f.BoolVar(&co.noTest, "no-test-mail", false, "do not send a test mail first")
	f.StringVar(&co.publishable, "stripe-publishable-key", "", "Stripe publishable key (pk_test_...)")
	f.StringVar(&co.location, "stripe-terminal-location", "", "Stripe Terminal location of real card readers (tml_..., optional)")
	f.BoolVar(&co.keepDemo, "keep-demo-payment", false, "keep demo payment on (the shop then does not use Stripe)")
	f.StringVar(&o.docker, "docker", "docker", "docker binary")
	return cmd
}

func runConfigure(ctx context.Context, o *options, co *configureOptions, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) error {
	s, err := composeStack(o, stderr)
	if err != nil {
		return err
	}
	env, err := settings(s)
	if err != nil {
		return err
	}
	local := deploy.IsLocalHost(env["API_HOST"])
	ask := interactive && !co.mail && !co.stripe
	if !ask && !co.mail && !co.stripe {
		return errors.New("give --mail and/or --stripe (or run it on a terminal to be asked)")
	}
	doMail, doStripe := co.mail, co.stripe
	if ask {
		choice, err := askChoice(ctx, in, stdout, "What to set up?", []string{"Mail", "Stripe payments", "Both"}, 3)
		if err != nil {
			return err
		}
		doMail, doStripe = choice != 2, choice != 1
	}
	changes := map[string]string{}
	if doMail {
		if err := configureMail(ctx, co, env, local, ask, in, stdout, changes); err != nil {
			return err
		}
	}
	if doStripe {
		if err := configureStripe(ctx, co, env, ask, in, stdout, changes); err != nil {
			return err
		}
	}
	// Written only when everything was checked: a failed test changes nothing.
	for k, v := range changes {
		if err := deploy.CheckEnvValue(v); err != nil {
			return fmt.Errorf("%s: %w (nothing changed)", k, err)
		}
	}
	if o.tag == "" && Commit == "" {
		// A development build restarts with the tag the stack runs.
		if o.tag = env["ZERO7_TAG"]; o.tag == "" {
			return errors.New("development build: start the stack once with compose up --tag <git-sha>")
		}
	}
	for _, k := range slices.Sorted(maps.Keys(changes)) {
		if err := deploy.SetEnvValue(s.EnvPath(), k, changes[k]); err != nil {
			return err
		}
	}
	fmt.Fprintln(stdout, "settings written:", s.EnvPath())
	fmt.Fprintln(stdout, "-> restarting the stack with the new settings")
	if o.timeout == 0 {
		o.timeout = 10 * time.Minute
	}
	if o.pull == "" {
		o.pull = "missing"
	}
	if o.registry == "" {
		o.registry = deploy.DefaultRegistry
	}
	if err := runUp(ctx, o, stdout, stderr); err != nil {
		return err
	}
	if doStripe {
		// The payment methods of the shop live in the database: populate switches them.
		env, err := settings(s)
		if err != nil {
			return err
		}
		fmt.Fprintln(stdout, "-> payment methods of the shop")
		return populate(ctx, s, env, stderr)
	}
	return nil
}

func configureMail(ctx context.Context, co *configureOptions, env map[string]string, local, ask bool,
	in *bufio.Reader, stdout io.Writer, changes map[string]string) error {
	mode := "smtp"
	switch {
	case co.mailOff:
		mode = "off"
	case co.mailpit:
		mode = "mailpit"
	case ask:
		options := []string{"Mail server (SMTP)", "Send no mail"}
		if local {
			options = append([]string{"Mailpit on this computer (https://" + localMailHost + ")"}, options...)
		}
		choice, err := askChoice(ctx, in, stdout, "Outgoing mail", options, 1)
		if err != nil {
			return err
		}
		switch options[choice-1] {
		case "Send no mail":
			mode = "off"
		case "Mail server (SMTP)":
			mode = "smtp"
		default:
			mode = "mailpit"
		}
	}
	switch mode {
	case "off":
		changes["EMAIL_DISABLED"] = "true"
		return nil
	case "mailpit":
		if !local {
			return errors.New("mailpit is only for a .localhost stack: give a mail server")
		}
		for k, v := range localMail {
			changes[k] = v
		}
		return nil
	}
	if ask {
		var err error
		if co.smtpHost, err = askValue(ctx, in, stdout, "Mail server host", nonLocal(env["SMTP_HOST"])); err != nil {
			return err
		}
		port, err := askValue(ctx, in, stdout, "Port (587 STARTTLS, 465 TLS)", portOr(env["SMTP_PORT"]))
		if err != nil {
			return err
		}
		if co.smtpPort, err = strconv.Atoi(port); err != nil {
			return fmt.Errorf("port %q is not a number", port)
		}
		if co.smtpUser, err = askValue(ctx, in, stdout, "Login (empty: none)", nonLocal(env["SMTP_USER"])); err != nil {
			return err
		}
		if co.from, err = askValue(ctx, in, stdout, "Sender address", fromOr(env)); err != nil {
			return err
		}
	}
	password := os.Getenv(smtpPasswordEnv)
	if ask && co.smtpUser != "" {
		var err error
		if password, err = readSecret(ctx, in, stdout, "Password of "+co.smtpUser); err != nil {
			return err
		}
	}
	if co.from == "" {
		co.from = fromOr(env)
	}
	host := strings.TrimSpace(co.smtpHost)
	if host == "" || !hostPattern.MatchString(strings.ToLower(host)) {
		return fmt.Errorf("mail server %q is not a host name", host)
	}
	if co.smtpPort < 1 || co.smtpPort > 65535 {
		return fmt.Errorf("port %d is out of range", co.smtpPort)
	}
	if co.smtpUser != "" && password == "" {
		return fmt.Errorf("the login %s needs a password (%s)", co.smtpUser, smtpPasswordEnv)
	}
	if !strings.Contains(co.from, "@") {
		return fmt.Errorf("sender %q is not an address", co.from)
	}
	if !co.noTest {
		to := env["STORE_EMAIL"]
		fmt.Fprintf(stdout, "-> test mail to %s through %s:%d\n", to, host, co.smtpPort)
		if err := testSMTP(ctx, host, co.smtpPort, co.smtpUser, password, co.from, to); err != nil {
			return fmt.Errorf("test mail failed, nothing changed: %w", err)
		}
		fmt.Fprintln(stdout, "   sent: check the inbox of", to)
	}
	changes["SMTP_HOST"] = host
	changes["SMTP_PORT"] = strconv.Itoa(co.smtpPort)
	changes["SMTP_USER"] = co.smtpUser
	changes["SMTP_PASSWORD"] = password
	changes["SMTP_TLS_CA_FILE"] = ""
	changes["EMAIL_FROM"] = co.from
	changes["EMAIL_DISABLED"] = "false"
	return nil
}

// stripeValue: prefix and at least one word character, as the apps' settings checks.
var stripeValue = regexp.MustCompile(`^(sk|rk|pk)_(test|live)_\w+$|^(whsec|tml)_\w+$`)

func configureStripe(ctx context.Context, co *configureOptions, env map[string]string, ask bool,
	in *bufio.Reader, stdout io.Writer, changes map[string]string) error {
	secret, webhook := os.Getenv(stripeSecretEnv), os.Getenv(stripeWebhookEnv)
	if ask {
		fmt.Fprintln(stdout, "Stripe test keys: dashboard.stripe.com → Developers → API keys (test mode).")
		var err error
		if co.publishable, err = askValue(ctx, in, stdout, "Publishable key (pk_test_...)", env["STRIPE_PUBLISHABLE_KEY"]); err != nil {
			return err
		}
		if secret, err = readSecret(ctx, in, stdout, "Secret key (sk_test_...)"); err != nil {
			return err
		}
		fmt.Fprintf(stdout, "Webhook endpoint for payment_intent.succeeded: https://%s/payments/stripe\n", env["API_HOST"])
		if webhook, err = readSecret(ctx, in, stdout, "Webhook signing secret (whsec_...)"); err != nil {
			return err
		}
		if co.location, err = askValue(ctx, in, stdout, "Terminal location of real card readers (tml_..., empty: none)", env["STRIPE_TERMINAL_LOCATION"]); err != nil {
			return err
		}
	}
	co.publishable = strings.TrimSpace(co.publishable)
	live := strings.HasPrefix(secret, "sk_live_") || strings.HasPrefix(secret, "rk_live_")
	switch {
	case !strings.HasPrefix(secret, "sk_test_") && !strings.HasPrefix(secret, "rk_test_") && !live:
		return fmt.Errorf("the secret key must start with sk_test_ (%s)", stripeSecretEnv)
	case !strings.HasPrefix(co.publishable, "pk_test_") && !strings.HasPrefix(co.publishable, "pk_live_"):
		return errors.New("the publishable key must start with pk_test_")
	case live != strings.HasPrefix(co.publishable, "pk_live_"):
		return errors.New("secret and publishable key are not from the same mode (test or live)")
	case !strings.HasPrefix(webhook, "whsec_"):
		// The api refuses to start with a secret key and no webhook (payments finished outside the browser).
		return fmt.Errorf("the webhook signing secret is required and starts with whsec_ (%s; Stripe → Developers → Webhooks, endpoint https://%s/payments/stripe)",
			stripeWebhookEnv, env["API_HOST"])
	case co.location != "" && !strings.HasPrefix(co.location, "tml_"):
		return errors.New("the terminal location starts with tml_")
	case !stripeValue.MatchString(secret) || !stripeValue.MatchString(co.publishable) || !stripeValue.MatchString(webhook) ||
		co.location != "" && !stripeValue.MatchString(co.location):
		// The apps check the same: a value they refuse would stop the stack at the restart.
		return errors.New("a Stripe value is incomplete or has other characters than letters, digits and _")
	}
	demo := env["PAYMENT_DEMO"] == "true" && co.keepDemo
	if ask && env["PAYMENT_DEMO"] == "true" {
		answer, err := askValue(ctx, in, stdout, "Turn demo payment off, so the shop pays through Stripe? (yes/no)", "yes")
		if err != nil {
			return err
		}
		demo = answer != "yes"
	}
	if live && demo {
		return errors.New("live keys with demo payment: orders would be marked paid without money; turn demo payment off")
	}
	fmt.Fprintln(stdout, "-> checking the secret key at Stripe")
	if err := checkStripe(ctx, secret); err != nil {
		return fmt.Errorf("the secret key was refused by Stripe, nothing changed: %w", err)
	}
	changes["STRIPE_PUBLISHABLE_KEY"] = co.publishable
	changes["STRIPE_SECRET_KEY"] = secret
	changes["STRIPE_WEBHOOK_SECRET"] = webhook
	changes["STRIPE_TERMINAL_LOCATION"] = co.location
	changes["PAYMENT_DEMO"] = strconv.FormatBool(demo)
	return nil
}

// askChoice shows numbered options and returns the chosen number (1-based).
func askChoice(ctx context.Context, in *bufio.Reader, stdout io.Writer, label string, options []string, def int) (int, error) {
	fmt.Fprintln(stdout, label)
	for i, o := range options {
		fmt.Fprintf(stdout, "  %d  %s\n", i+1, o)
	}
	answer, err := ask(ctx, in, stdout, "Choice", strconv.Itoa(def))
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(answer)
	if err != nil || n < 1 || n > len(options) {
		return 0, fmt.Errorf("unknown choice %q", answer)
	}
	return n, nil
}

// askValue asks with a default; "-" clears the value.
func askValue(ctx context.Context, in *bufio.Reader, stdout io.Writer, label, def string) (string, error) {
	v, err := ask(ctx, in, stdout, label, def)
	if v == "-" {
		return "", err
	}
	return v, err
}

func nonLocal(v string) string {
	if v == localMail["SMTP_HOST"] {
		return ""
	}
	return v
}

func portOr(v string) string {
	if v == "" || v == localMail["SMTP_PORT"] {
		return "587"
	}
	return v
}

func fromOr(env map[string]string) string {
	if v := env["EMAIL_FROM"]; v != "" {
		return v
	}
	return env["STORE_EMAIL"]
}

// sendTestMail delivers one mail like the services do: TLS on 465, else STARTTLS required.
func sendTestMail(ctx context.Context, host string, port int, user, password, from, to string) error {
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	d := net.Dialer{Timeout: 20 * time.Second}
	cfg := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	var conn net.Conn
	var err error
	if port == 465 {
		conn, err = (&tls.Dialer{NetDialer: &d, Config: cfg}).DialContext(ctx, "tcp", addr)
	} else {
		conn, err = d.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return err
	}
	_ = conn.SetDeadline(time.Now().Add(time.Minute))
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return err
	}
	defer func() { _ = c.Close() }()
	if port != 465 {
		if ok, _ := c.Extension("STARTTLS"); !ok {
			return errors.New("the server offers no STARTTLS")
		}
		if err := c.StartTLS(cfg); err != nil {
			return err
		}
	}
	if user != "" {
		if err := c.Auth(smtp.PlainAuth("", user, password, host)); err != nil {
			return fmt.Errorf("login: %w", err)
		}
	}
	if err := c.Mail(addressOf(from)); err != nil {
		return err
	}
	if err := c.Rcpt(to); err != nil {
		return err
	}
	w, err := c.Data()
	if err != nil {
		return err
	}
	msg := "From: " + from + "\r\nTo: " + to + "\r\nSubject: zero-7 test mail\r\n" +
		"Date: " + time.Now().Format(time.RFC1123Z) + "\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" +
		"The mail settings of zero-7 work.\r\n"
	if _, err := io.WriteString(w, msg); err != nil {
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return c.Quit()
}

// addressOf takes the address out of `Name <a@b>`.
func addressOf(from string) string {
	if i, j := strings.LastIndex(from, "<"), strings.LastIndex(from, ">"); i >= 0 && j > i {
		return from[i+1 : j]
	}
	return strings.TrimSpace(from)
}

// stripeKeyWorks lists one PaymentIntent: the app needs that right, also with a restricted key.
func stripeKeyWorks(ctx context.Context, key string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.stripe.com/v1/payment_intents?limit=1", nil)
	if err != nil {
		return err
	}
	req.SetBasicAuth(key, "")
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}
