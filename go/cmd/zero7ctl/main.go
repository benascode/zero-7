// Command zero7ctl renders and deploys zero-7 to Kubernetes, OpenShift and Docker Compose.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/benascode/zero-7/go/internal/cli"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := cli.Main(ctx, os.Stdin, os.Stdout, os.Stderr, os.Args[1:])
	stop()
	os.Exit(code)
}
