package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/stock"
)

// newUserPasswordEnv sets the password of the new user instead of a generated one.
const newUserPasswordEnv = "ZERO7_NEW_USER_PASSWORD" //nolint:gosec // G101: a variable name

func newUserCmd(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) *cobra.Command {
	so := &o.stock
	var s stock.Staff
	cmd := &cobra.Command{Use: "user", Short: "Staff users of the shop, till and dashboard"}
	addCmd := &cobra.Command{
		Use:   "add [e-mail]",
		Short: "Add a staff user with the role verkauf, lager or filialleitung",
		Long: "The e-mail address is the login name. The password is generated and copied to the clipboard\n" +
			"(never printed); " + newUserPasswordEnv + " sets one instead. Without --api-url the user is added to the\n" +
			"local compose stack as superadmin; with --api-url (Kubernetes, OpenShift) it signs in as --user\n" +
			"with the password from " + passwordEnv + ". The role decides what the user sees: verkauf the\n" +
			"till, lager the stock views, filialleitung also registers, bookkeeping and discounts.",
		Args: cobra.MaximumNArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			ctx := c.Context()
			if len(args) == 1 {
				s.Email = strings.TrimSpace(args[0])
			} else if !interactive {
				return errors.New("give the e-mail address of the new user")
			}
			if interactive {
				roles := "Role (" + strings.Join(stock.StaffRoles, ", ") + ")"
				for _, q := range []struct {
					label string
					v     *string
				}{{"E-mail (login name)", &s.Email}, {"First name", &s.FirstName}, {"Last name", &s.LastName}, {roles, &s.Role}} {
					// Given on the command line: not asked again (the role has a default and is always asked).
					if *q.v != "" && q.label != roles {
						continue
					}
					v, err := ask(ctx, in, stdout, q.label, *q.v)
					if err != nil {
						return err
					}
					*q.v = strings.TrimSpace(v)
				}
			}
			generated := false
			s.Password = os.Getenv(newUserPasswordEnv)
			if s.Password == "" {
				pw, err := deploy.Secret(32)
				if err != nil {
					return err
				}
				s.Password, generated = pw, true
			}
			if err := s.Check(); err != nil {
				return err
			}
			client, err := userClient(ctx, o, so, stderr)
			if err != nil {
				return err
			}
			defer client.Logout(context.WithoutCancel(ctx))
			if err := stock.AddStaff(ctx, client, s); err != nil {
				return err
			}
			fmt.Fprintf(stdout, "staff user %s added with role %s\n", s.Email, s.Role)
			if !generated {
				return nil
			}
			if err := copyToClipboard(ctx, []byte(s.Password)); err != nil {
				return fmt.Errorf("the user exists, but there is no clipboard (%w): set a new password in the dashboard "+
					"(Settings → Administrators) or add users with %s next time", err, newUserPasswordEnv)
			}
			fmt.Fprintln(stdout, "password copied to the clipboard: hand it over, the user changes it in the dashboard (profile)")
			return nil
		},
	}
	f := addCmd.Flags()
	f.StringVar(&s.FirstName, "first-name", "", "first name (required)")
	f.StringVar(&s.LastName, "last-name", "", "last name (required)")
	f.StringVar(&s.Role, "role", "verkauf", "role: "+strings.Join(stock.StaffRoles, ", "))
	f.StringVar(&so.apiURL, "api-url", "", "API base URL of a Kubernetes or OpenShift installation (default: the local compose stack)")
	f.StringVar(&so.user, "user", "superadmin", "staff user that signs in with --api-url")
	f.StringVar(&o.docker, "docker", "docker", "docker binary (compose stack)")
	cmd.AddCommand(addCmd)
	return cmd
}

// userClient signs in to the installation: --api-url, else the local compose stack.
func userClient(ctx context.Context, o *options, so *stockOptions, stderr io.Writer) (*stock.Client, error) {
	if so.apiURL != "" {
		if so.timeout == 0 {
			so.timeout = time.Minute
		}
		return stockClient(ctx, so)
	}
	s, err := composeStack(o, stderr)
	if err != nil {
		return nil, err
	}
	env, err := settings(s)
	if err != nil {
		return nil, errors.Join(err, errors.New("for Kubernetes or OpenShift give --api-url"))
	}
	return seedClient(ctx, s, env)
}
