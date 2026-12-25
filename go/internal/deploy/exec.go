package deploy

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
)

// ExecRunner runs commands on the local machine; stderr streams to Stderr.
type ExecRunner struct {
	Stderr io.Writer
}

// Run implements Runner.
func (r ExecRunner) Run(ctx context.Context, c Cmd) ([]byte, error) {
	cmd := exec.CommandContext(ctx, c.Name, c.Args...)
	if c.Stdin != nil {
		cmd.Stdin = bytes.NewReader(c.Stdin)
	}
	if len(c.Env) > 0 {
		cmd.Env = append(os.Environ(), c.Env...)
	}
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = r.Stderr
	if c.Quiet {
		cmd.Stderr = &errOut
	}
	if err := cmd.Run(); err != nil {
		if c.Quiet && r.Stderr != nil {
			_, _ = r.Stderr.Write(errOut.Bytes())
		}
		return out.Bytes(), fmt.Errorf("%s: %w", c.Name, err)
	}
	return out.Bytes(), nil
}

// DryRunner skips every command except rendering; the callers already log each command.
type DryRunner struct {
	Real Runner
}

// Run implements Runner.
func (r DryRunner) Run(ctx context.Context, c Cmd) ([]byte, error) {
	if len(c.Args) > 0 && c.Args[0] == "kustomize" {
		return r.Real.Run(ctx, c)
	}
	return nil, nil
}
