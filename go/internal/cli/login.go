package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/spf13/cobra"
	"k8s.io/client-go/rest"

	"github.com/benascode/zero-7/go/internal/kube"
)

// openShiftTokenEnv holds the token for openshift login without a question (never a flag:
// flags end up in shell history and process lists).
const openShiftTokenEnv = "ZERO7_OPENSHIFT_TOKEN" //nolint:gosec // G101: a variable name

// checkLogin asks the cluster who the token belongs to; replaced in tests.
var checkLogin = func(ctx context.Context, server, token string, ca []byte) (string, error) {
	c, err := kube.New(&rest.Config{Host: server, BearerToken: token, TLSClientConfig: rest.TLSClientConfig{CAData: ca}})
	if err != nil {
		return "", err
	}
	return c.WhoAmI(ctx)
}

func newOpenShiftLoginCmd(in *bufio.Reader, interactive bool, stdout io.Writer) *cobra.Command {
	var server, caFile string
	cmd := &cobra.Command{
		Use:   "login",
		Short: "Sign in to an OpenShift cluster with an API token (no oc needed)",
		Long: "Asks for the API address (https://api.<cluster>:6443) and the token (hidden). The token comes\n" +
			"from the web console: your name at the top right, \"Copy login command\", \"Display Token\".\n" +
			"zero7ctl checks it and keeps it in its own file (mode 0600), not in ~/.kube/config; the openshift\n" +
			"commands use it. Without questions: --server and the token in " + openShiftTokenEnv + ".",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			ctx := c.Context()
			var err error
			// Hidden first: a pasted "oc login --token=sha256~... --server=..." gives both, and
			// the token never shows on the screen.
			token := os.Getenv(openShiftTokenEnv)
			if token == "" {
				if !interactive {
					return fmt.Errorf("set %s to the token", openShiftTokenEnv)
				}
				if token, err = readSecret(ctx, in, stdout, "Token (or the whole oc login command, hidden)"); err != nil {
					return err
				}
			}
			if s := loginServer(token); s != "" {
				// A pasted command for another cluster than --server: the token is not sent there.
				if server != "" && !sameServer(server, s) {
					return errors.New("the pasted login command is for another cluster than --server")
				}
				server = s
			}
			token = loginToken(token)
			if token == "" {
				return errors.New("no token")
			}
			if server == "" {
				if !interactive {
					return errors.New("give --server")
				}
				if server, err = askLine(ctx, in, stdout, "API address (https://api.<cluster>:6443)"); err != nil {
					return err
				}
			}
			if server, err = apiServer(server); err != nil {
				return err
			}
			var ca []byte
			if caFile != "" {
				if ca, err = os.ReadFile(caFile); err != nil {
					return err
				}
			}
			user, err := checkLogin(ctx, server, token, ca)
			if err != nil {
				return fmt.Errorf("sign-in refused by %s: %w", server, err)
			}
			path := kube.ConfigFile("openshift")
			if path == "" {
				return errors.New("no configuration folder for the login")
			}
			if err := kube.WriteConfig(path, server, token, ca); err != nil {
				return err
			}
			fmt.Fprintf(stdout, "signed in to %s as %s (kept in %s; zero7ctl openshift logout removes it)\n", server, user, path)
			return nil
		},
	}
	cmd.Flags().StringVar(&server, "server", "", "API address of the cluster, e.g. https://api.example.ch:6443")
	cmd.Flags().StringVar(&caFile, "certificate-authority", "", "CA file of a cluster with a private certificate (default: system CAs)")
	return cmd
}

// apiHostPattern is a DNS name or an IPv4 address (no flags, no token-like text).
var apiHostPattern = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$`)

// apiServer checks the API address: HTTPS, a host, nothing else.
func apiServer(s string) (string, error) {
	s = strings.TrimSpace(s)
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Scheme != "https" || !apiHostPattern.MatchString(u.Hostname()) || u.User != nil || (u.Path != "" && u.Path != "/") ||
		u.RawQuery != "" || u.Fragment != "" {
		// The input is not repeated: it may hold a pasted token.
		return "", errors.New("not an API address like https://api.example.ch:6443")
	}
	return "https://" + u.Host, nil
}

// sameServer compares two API addresses as apiServer writes them.
func sameServer(a, b string) bool {
	x, errA := apiServer(a)
	y, errB := apiServer(b)
	return errA == nil && errB == nil && strings.EqualFold(x, y)
}

// loginServer takes the API address from a pasted oc login command: "--server=...",
// "--server ..." or the address as argument ("oc login https://api...:6443 --token=...").
// A flag in place of the value gives none (it may be the token).
func loginServer(s string) string {
	f := strings.Fields(s)
	for i, w := range f {
		if v, ok := strings.CutPrefix(w, "--server="); ok {
			return flagValue(v)
		}
		if (w == "--server" || w == "-s") && i+1 < len(f) {
			return flagValue(f[i+1])
		}
	}
	// The address as argument, anywhere after "oc login" (a value of a flag "-x value" is none).
	if len(f) > 2 && f[0] == "oc" && f[1] == "login" {
		for i := 2; i < len(f); i++ {
			if strings.HasPrefix(f[i], "-") {
				if !strings.Contains(f[i], "=") && i+1 < len(f) && !strings.HasPrefix(f[i+1], "https://") {
					i++ // "-u name" and the like
				}
				continue
			}
			return f[i]
		}
	}
	return ""
}

func flagValue(v string) string {
	if strings.HasPrefix(v, "-") {
		return ""
	}
	return v
}

// loginToken takes the token from a pasted oc login command, or the input as it is.
func loginToken(s string) string {
	for _, f := range strings.Fields(s) {
		if t, ok := strings.CutPrefix(f, "--token="); ok {
			return t
		}
	}
	if f := strings.Fields(s); len(f) == 1 {
		return f[0]
	}
	return ""
}

func newOpenShiftLogoutCmd(stdout io.Writer) *cobra.Command {
	return &cobra.Command{
		Use:   "logout",
		Short: "Remove the login of zero7ctl openshift login (the token stays valid until it expires)",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			path := kube.ConfigFile("openshift")
			if err := os.Remove(path); err != nil {
				if errors.Is(err, os.ErrNotExist) {
					fmt.Fprintln(stdout, "not signed in")
					return nil
				}
				return err
			}
			fmt.Fprintln(stdout, "login removed:", path)
			return nil
		},
	}
}

func newOpenShiftPasswordCmd(oo *openshiftOptions, stdout io.Writer) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "password",
		Short: "Copy the password of the user superadmin of openshift setup to the clipboard (never printed)",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			return copySetupPassword(c.Context(), oo.dir, overlayDir, "openshift", stdout)
		},
	}
	cmd.Flags().StringVar(&oo.dir, "dir", openshiftDir, "working folder of openshift setup")
	return cmd
}
