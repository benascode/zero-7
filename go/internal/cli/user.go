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
	installFlags := func(c *cobra.Command) {
		c.Flags().StringVar(&so.apiURL, "api-url", "", "API base URL of a Kubernetes or OpenShift installation (default: the local compose stack)")
		c.Flags().StringVar(&so.user, "user", "superadmin", "staff user that signs in with --api-url")
		c.Flags().StringVar(&o.docker, "docker", "docker", "docker binary (compose stack)")
	}
	installFlags(addCmd)

	passwordCmd := &cobra.Command{
		Use:   "password <e-mail>",
		Short: "Give a staff user a new password (copied to the clipboard, never printed)",
		Long: "Generates a new password and copies it to the clipboard; " + newUserPasswordEnv + " sets one instead.\n" +
			"Paste it at once where it goes (a message to the user): the next copy replaces it.",
		Args: cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			ctx := c.Context()
			email := strings.TrimSpace(args[0])
			pw, generated := os.Getenv(newUserPasswordEnv), false
			if pw == "" {
				var err error
				if pw, err = deploy.Secret(32); err != nil {
					return err
				}
				generated = true
			}
			client, err := userClient(ctx, o, so, stderr)
			if err != nil {
				return err
			}
			defer client.Logout(context.WithoutCancel(ctx))
			if generated {
				// Copied first: without a clipboard the old password stays.
				if err := copyToClipboard(ctx, []byte(pw)); err != nil {
					return fmt.Errorf("no clipboard (%w): nothing changed; set the password with %s", err, newUserPasswordEnv)
				}
			}
			if err := stock.SetStaffPassword(ctx, client, email, pw); err != nil {
				return err
			}
			if generated {
				fmt.Fprintf(stdout, "new password of %s copied to the clipboard: paste it now, the next copy replaces it\n", email)
			} else {
				fmt.Fprintf(stdout, "password of %s set\n", email)
			}
			return nil
		},
	}
	installFlags(passwordCmd)

	var yes bool
	removeCmd := &cobra.Command{
		Use:   "remove <e-mail>",
		Short: "Remove a staff user (the sign-in; orders and receipts keep the name)",
		Args:  cobra.ExactArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			ctx := c.Context()
			email := strings.TrimSpace(args[0])
			if !yes {
				if !interactive {
					return errors.New("not on a terminal: confirm with --yes")
				}
				answer, err := askLine(ctx, in, stdout, "Remove the staff user "+email+"? Type yes")
				if err != nil {
					return err
				}
				if answer != "yes" {
					return errors.New("nothing removed")
				}
			}
			client, err := userClient(ctx, o, so, stderr)
			if err != nil {
				return err
			}
			defer client.Logout(context.WithoutCancel(ctx))
			if err := stock.RemoveStaff(ctx, client, email); err != nil {
				return err
			}
			fmt.Fprintf(stdout, "staff user %s removed\n", email)
			return nil
		},
	}
	removeCmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask")
	installFlags(removeCmd)
	cmd.AddCommand(addCmd, passwordCmd, removeCmd)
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
