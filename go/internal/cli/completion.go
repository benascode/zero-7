package cli

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
)

// completionMarker marks the lines completion install adds to a shell start file.
const completionMarker = "# zero7ctl: tab completion"

// addCompletionInstall adds "completion install" to cobra's completion command.
func addCompletionInstall(root *cobra.Command, stdout io.Writer) {
	root.InitDefaultCompletionCmd()
	var comp *cobra.Command
	for _, c := range root.Commands() {
		if c.Name() == "completion" {
			comp = c
		}
	}
	if comp == nil {
		return
	}
	var shell string
	install := &cobra.Command{
		Use:   "install",
		Short: "Turn on tab completion of zero7ctl in your shell (zsh, bash or fish; new terminals)",
		Long: "zsh and bash: adds two lines to ~/.zshrc or ~/.bashrc; fish: writes its completion file.\n" +
			"It adds the lines once (running it again changes nothing). Open a new terminal afterwards.",
		Args: cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			if shell == "" {
				shell = filepath.Base(os.Getenv("SHELL"))
			}
			home, err := os.UserHomeDir()
			if err != nil {
				return err
			}
			switch shell {
			case "zsh":
				// zsh completes only with its completion system: started here unless it runs already.
				return appendOnce(filepath.Join(home, ".zshrc"),
					"(( $+functions[compdef] )) || { autoload -Uz compinit && compinit }\n"+
						"source <(zero7ctl completion zsh)\n", stdout)
			case "bash":
				return appendOnce(filepath.Join(home, ".bashrc"), "source <(zero7ctl completion bash)\n", stdout)
			case "fish":
				var b bytes.Buffer
				if err := root.GenFishCompletion(&b, true); err != nil {
					return err
				}
				path := filepath.Join(home, ".config", "fish", "completions", "zero7ctl.fish")
				if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
					return err
				}
				if err := os.WriteFile(path, b.Bytes(), 0o600); err != nil {
					return err
				}
				fmt.Fprintln(stdout, "written:", path, "(new fish sessions complete zero7ctl)")
				return nil
			case "":
				return errors.New("unknown shell: give --shell zsh, bash or fish (PowerShell: zero7ctl completion powershell --help)")
			}
			return fmt.Errorf("shell %q: zsh, bash or fish (others: zero7ctl completion --help)", shell)
		},
	}
	install.Flags().StringVar(&shell, "shell", "", "zsh, bash or fish (default: from $SHELL)")
	comp.AddCommand(install)
}

// appendOnce adds lines with the marker to a shell start file unless the marker is there.
func appendOnce(path, lines string, stdout io.Writer) error {
	b, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if bytes.Contains(b, []byte(completionMarker)) {
		fmt.Fprintln(stdout, "tab completion is on already in", path)
		return nil
	}
	block := completionMarker + "\n" + lines
	if len(b) > 0 && !strings.HasSuffix(string(b), "\n") {
		block = "\n" + block
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	_, werr := f.WriteString(block)
	if err := errors.Join(werr, f.Close()); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "tab completion added to %s: open a new terminal\n", path)
	return nil
}
