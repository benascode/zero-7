package cli

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

type menuItem struct {
	label string
	args  []string
}

var menuItems = []menuItem{
	{"Set up and start the stack (first time)", []string{"compose", "setup"}},
	{"Start or update the stack", []string{"compose", "up"}},
	{"Load the demo data", []string{"compose", "seed"}},
	{"Open shop, till and dashboard", []string{"compose", "open"}},
	{"Trust the local certificates (localhost)", []string{"compose", "trust"}},
	{"Set up mail and Stripe payments", []string{"compose", "configure"}},
	{"Copy the admin password", []string{"compose", "password"}},
	{"Add a staff user", []string{"user", "add"}},
	{"Show the status", []string{"compose", "status"}},
	{"Show the logs", []string{"compose", "logs"}},
	{"Stop the stack (data is kept)", []string{"compose", "down"}},
	{"Move the stack to another folder", []string{"compose", "move"}},
	{"Remove the stack and all its data (teardown)", []string{"compose", "teardown"}},
	{"Update zero7ctl", []string{"update"}},
}

// runMenu offers the commands of the local stack by number, until Quit, end of input or Ctrl-C.
func runMenu(ctx context.Context, in *bufio.Reader, stdout, stderr io.Writer) int {
	for {
		where := menuStack()
		fmt.Fprintf(stdout, "\nzero7ctl %s · stack in %s\n", versionString(), where)
		for i, it := range menuItems {
			fmt.Fprintf(stdout, " %2d  %s\n", i+1, it.label)
		}
		fmt.Fprintf(stdout, "  0  Quit\nChoice: ")
		line, err := readLine(ctx, in)
		if ctx.Err() != nil {
			fmt.Fprintln(stdout)
			return 1
		}
		choice := strings.TrimSpace(line)
		if err != nil && (choice == "" || !errors.Is(err, io.EOF)) {
			fmt.Fprintln(stdout)
			return 0
		}
		n, convErr := strconv.Atoi(choice)
		switch {
		case choice == "":
			continue
		case convErr != nil || n < 0 || n > len(menuItems):
			fmt.Fprintf(stdout, "unknown choice %q\n", choice)
			continue
		case n == 0:
			return 0
		}
		it := menuItems[n-1]
		fmt.Fprintf(stdout, "\n== %s (zero7ctl %s)\n", it.label, strings.Join(it.args, " "))
		code := execute(ctx, in, true, stdout, stderr, it.args)
		if code == 0 {
			fmt.Fprintln(stdout, "== done")
		}
		if it.args[0] == "update" {
			// The program may be replaced even when the stack update failed: this process is
			// the old one, so the next menu must come from a new start.
			fmt.Fprintln(stdout, "start zero7ctl again")
			return code
		}
		if ctx.Err() != nil {
			return 1
		}
		if errors.Is(err, io.EOF) {
			return 0
		}
	}
}
