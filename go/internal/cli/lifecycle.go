package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/benascode/zero-7/go/internal/deploy"
)

// newLifecycleCmds: compose move and compose teardown.
func newLifecycleCmds(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) []*cobra.Command {
	// Own variables: flags write their defaults into options when they are registered.
	var moveTimeout time.Duration
	moveCmd := &cobra.Command{
		Use:   "move [folder]",
		Short: "Move the stack to another folder; the data (Docker volumes) stays",
		Long: "Stops the stack, moves its folder (settings, certificates, stack files) to <folder>, remembers\n" +
			"the new place for later commands and starts the stack there again.",
		Args: cobra.MaximumNArgs(1),
		RunE: func(c *cobra.Command, args []string) error {
			to := ""
			if len(args) == 1 {
				to = args[0]
			} else if interactive {
				var err error
				if to, err = askLine(c.Context(), in, stdout, "New folder of the stack (e.g. ~/Projects/zero7)"); err != nil {
					return err
				}
			}
			if to == "" {
				return errors.New("give the new folder")
			}
			if rest, ok := strings.CutPrefix(to, "~"); ok && (rest == "" || rest[0] == '/' || rest[0] == '\\') {
				home, err := os.UserHomeDir()
				if err != nil {
					return err
				}
				to = home + rest
			}
			o.timeout = moveTimeout
			return runMove(c.Context(), o, to, stdout, stderr)
		},
	}
	moveCmd.Flags().StringVar(&o.docker, "docker", "docker", "docker binary")
	moveCmd.Flags().DurationVar(&moveTimeout, "timeout", 10*time.Minute, "timeout for the start")

	var yes bool
	teardownCmd := &cobra.Command{
		Use:   "teardown",
		Short: "Remove the stack completely: containers, all data, the local certificate trust and the folder",
		Long: "Deletes the containers and the Docker volumes (all orders, products and receipts), takes back\n" +
			"the trust of the local CA (compose trust) and deletes the stack folder. zero7ctl itself stays.\n" +
			"Asks to type delete; --yes skips the question.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			if !yes && !interactive {
				return errors.New("not on a terminal: confirm with --yes")
			}
			return runTeardown(c.Context(), o, in, !yes, stdout, stderr)
		},
	}
	teardownCmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask")
	teardownCmd.Flags().StringVar(&o.docker, "docker", "docker", "docker binary")
	return []*cobra.Command{moveCmd, teardownCmd}
}

func runMove(ctx context.Context, o *options, to string, stdout, stderr io.Writer) error {
	if !bundleAvailable() {
		return errors.New("only for a stack of a release build (a repository checkout stays where it is)")
	}
	from, err := stackRoot(o)
	if err != nil {
		return err
	}
	dst, err := filepath.Abs(to)
	if err != nil {
		return err
	}
	if sameDir(from, dst) {
		return fmt.Errorf("the stack is already in %s", dst)
	}
	if rel, err := filepath.Rel(from, dst); err == nil && filepath.IsLocal(rel) {
		return errors.New("the new folder must not be inside the stack folder")
	}
	if _, err := os.Lstat(dst); err == nil {
		return fmt.Errorf("%s exists already: give a new folder", dst)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	s, err := composeStack(o, stderr)
	if err != nil {
		return err
	}
	if o.envFile != "" {
		return errors.New("--env-file: move the stack with its settings in docker-compose/.env")
	}
	env, err := settings(s)
	if err != nil {
		return err
	}
	if err := checkOwnStack(ctx, s, o.docker); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> stopping the stack in", from)
	if err := stream(ctx, manage(s, env, "down", "--remove-orphans"), stdout, stderr); err != nil {
		return err
	}
	// A stack of v1.0 still runs under the old project name; its labels name the old folder.
	if _, err := s.Run.Run(ctx, deploy.Cmd{Name: o.docker, Args: []string{"compose", "--project-name",
		deploy.LegacyComposeProject, "down", "--remove-orphans"}}); err != nil {
		return fmt.Errorf("stop the old stack: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil { //nolint:gosec // G301: a normal folder of the user
		return err
	}
	if err := moveTree(from, dst); err != nil {
		return fmt.Errorf("move %s to %s: %w (the stack is stopped; start it again with zero7ctl compose up)", from, dst, err)
	}
	fmt.Fprintln(stdout, "-> moved to", dst)
	switch {
	case o.root != "":
		o.root = dst
	case os.Getenv(homeEnv) != "":
		fmt.Fprintf(stdout, "set %s=%s from now on (it still names the old folder)\n", homeEnv, dst)
		o.root = dst
	default:
		if err := rememberStack(dst); err != nil {
			return err
		}
	}
	if o.pull == "" {
		o.pull = "missing"
	}
	if o.registry == "" {
		o.registry = deploy.DefaultRegistry
	}
	return runUp(ctx, o, stdout, stderr)
}

// moveTree renames the folder, or copies and deletes it across file systems.
func moveTree(from, to string) error {
	if err := os.Rename(from, to); err == nil {
		return nil
	}
	if err := copyTree(from, to); err != nil {
		_ = os.RemoveAll(to)
		return err
	}
	return os.RemoveAll(from)
}

func copyTree(from, to string) error {
	return filepath.WalkDir(from, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(from, p)
		if err != nil {
			return err
		}
		target := filepath.Join(to, rel)
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			return os.MkdirAll(target, info.Mode().Perm())
		case info.Mode().IsRegular():
			data, err := os.ReadFile(p) //nolint:gosec // G304: files of the stack folder
			if err != nil {
				return err
			}
			return os.WriteFile(target, data, info.Mode().Perm()) //nolint:gosec // G703: below the new stack folder
		default:
			return fmt.Errorf("%s is not a regular file or folder", p)
		}
	})
}

func runTeardown(ctx context.Context, o *options, in *bufio.Reader, ask bool, stdout, stderr io.Writer) error {
	root, err := stackRoot(o)
	if err != nil {
		return err
	}
	// Only a stack folder: --root or ZERO7_HOME may name any folder.
	if _, err := os.Stat(filepath.Join(root, "docker-compose", "compose.yml")); err != nil {
		return fmt.Errorf("%s holds no zero-7 stack (docker-compose/compose.yml)", root)
	}
	checkout := false
	if _, err := os.Stat(filepath.Join(root, ".git")); err == nil {
		checkout = true
	}
	s, err := composeStack(o, stderr)
	if err != nil {
		return err
	}
	// Containers of a stack in another folder are not this one's to delete.
	if err := checkOwnStack(ctx, s, o.docker); err != nil {
		return err
	}
	if ask {
		what := "the stack folder " + root
		if checkout {
			what = "the stack's data (the repository stays)"
		}
		fmt.Fprintf(stdout, "This deletes all data of the stack (orders, products, receipts) and %s.\n", what)
		answer, err := askLine(ctx, in, stdout, "Type delete to go on")
		if err != nil {
			return err
		}
		if answer != "delete" {
			return errors.New("nothing deleted")
		}
	}
	if _, err := os.Stat(filepath.Join(s.Dir, caFile)); err == nil {
		// Without the file the trust could not be taken back later: stop before deleting.
		if err := untrust(ctx, s, filepath.Join(s.Dir, caFile), stdout); err != nil {
			return fmt.Errorf("the local CA is still trusted (%w): run zero7ctl compose trust --remove, then teardown again", err)
		}
	}
	fmt.Fprintln(stdout, "-> stopping the stack and deleting its data")
	env, err := settings(s)
	if err == nil {
		c := manage(s, env, "down", "--volumes", "--remove-orphans")
		if o.verbose {
			err = stream(ctx, c, stdout, stderr)
		} else {
			c.Quiet = true
			_, err = s.Run.Run(ctx, c)
		}
		if err != nil {
			return err
		}
	}
	// Also volumes without a settings file and those of the old project name. Quiet: compose
	// warns when a project has nothing left ("No resource found to remove").
	for _, p := range []string{deploy.ComposeProject, deploy.LegacyComposeProject} {
		if _, err := s.Run.Run(ctx, deploy.Cmd{Name: o.docker, Args: []string{"compose", "--project-name", p,
			"down", "--volumes", "--remove-orphans"}, Quiet: true}); err != nil {
			return fmt.Errorf("remove the containers and data: %w", err)
		}
	}
	if left, err := projectVolumes(ctx, s.Run, o.docker); err != nil {
		return err
	} else if left != "" {
		return fmt.Errorf("data still there (%s): stop what uses it and run teardown again", left)
	}
	fmt.Fprintln(stdout, "-> containers and data removed")
	if checkout {
		fmt.Fprintln(stdout, "repository kept:", root)
		return nil
	}
	if err := os.RemoveAll(root); err != nil {
		return err
	}
	if err := forgetStack(root); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> folder removed:", root)
	return nil
}

// askLine reads one answer without a default.
func askLine(ctx context.Context, in *bufio.Reader, stdout io.Writer, label string) (string, error) {
	fmt.Fprintf(stdout, "%s: ", label)
	line, err := readLine(ctx, in)
	if err != nil && (!errors.Is(err, io.EOF) || line == "") {
		return "", fmt.Errorf("no answer: %w", err)
	}
	return strings.TrimSpace(line), nil
}
