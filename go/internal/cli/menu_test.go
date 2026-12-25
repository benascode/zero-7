package cli

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
)

type failing struct{}

func (failing) Run(context.Context, deploy.Cmd) ([]byte, error) {
	return nil, errors.New("exit status 1")
}

func TestMenu(t *testing.T) {
	fakeRelease(t)
	calls := fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	var out, errOut bytes.Buffer
	status := 0
	for i, it := range menuItems {
		if strings.Join(it.args, " ") == "compose status" {
			status = i + 1
		}
	}
	in := bufio.NewReader(strings.NewReader(fmt.Sprintf("42\n\n%d\n0\n", status)))
	if code := runMenu(context.Background(), in, &out, &errOut); code != 0 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	for _, want := range []string{"zero7ctl v1.0.0 (0123456789ab)", " 1  Set up and start the stack", "unknown choice \"42\"",
		"== Show the status (zero7ctl compose status)", "== done"} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("missing %q in\n%s", want, out.String())
		}
	}
	if len(*calls) != 1 {
		t.Errorf("calls %v", *calls)
	}
	// End of input quits too.
	if code := runMenu(context.Background(), bufio.NewReader(strings.NewReader("")), &out, &errOut); code != 0 {
		t.Errorf("EOF: exit %d", code)
	}
}

func TestMainShowsTheMenuOnlyOnATerminal(t *testing.T) {
	old := isTerminal
	t.Cleanup(func() { isTerminal = old })
	isTerminal = func(io.Reader) bool { return false }
	var out bytes.Buffer
	if code := Main(context.Background(), strings.NewReader("0\n"), &out, &out, nil); code != 0 || strings.Contains(out.String(), "Choice:") {
		t.Fatalf("no terminal: %d %s", code, out.String())
	}
}
