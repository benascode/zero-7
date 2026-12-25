package cli

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/benascode/zero-7/go/internal/deploy"
)

// The volumes of stacks set up before v1.1 belong to the compose project zero7-prod. compose up
// moves their data to the volumes of the project zero7 once, then removes the old volumes.

// legacyVolumes lists the volumes of the old project ("" when there are none).
func legacyVolumes(ctx context.Context, run deploy.Runner, docker string) ([]string, error) {
	return volumesOf(ctx, run, docker, deploy.LegacyComposeProject)
}

func volumesOf(ctx context.Context, run deploy.Runner, docker, project string) ([]string, error) {
	out, err := run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"volume", "ls", "--quiet",
		"--filter", "label=com.docker.compose.project=" + project}})
	if err != nil {
		return nil, fmt.Errorf("docker: %w (is Docker running?)", err)
	}
	return strings.Fields(string(out)), nil
}

// copyImage is an image of the stack with a shell: the PostgreSQL image of compose.yml.
var copyImagePattern = regexp.MustCompile(`(?m)^\s*image:\s*(postgres:\S+)\s*$`)

func copyImage(composeDir string) (string, error) {
	b, err := os.ReadFile(filepath.Join(composeDir, "compose.yml"))
	if err != nil {
		return "", err
	}
	m := copyImagePattern.FindSubmatch(b)
	if m == nil {
		return "", fmt.Errorf("no postgres image in %s", filepath.Join(composeDir, "compose.yml"))
	}
	return string(m[1]), nil
}

// migrateLegacyProject stops the containers of the old project and copies each of its volumes
// into the volume of the new project. It returns the old volumes to remove after a successful
// start; nothing when there is no old stack.
func migrateLegacyProject(ctx context.Context, s deploy.ComposeStack, docker string, log io.Writer) ([]string, error) {
	old, err := legacyVolumes(ctx, s.Run, docker)
	if err != nil || len(old) == 0 {
		return nil, err
	}
	current, err := volumesOf(ctx, s.Run, docker, deploy.ComposeProject)
	if err != nil {
		return nil, err
	}
	if len(current) > 0 {
		return nil, fmt.Errorf("both the old volumes (%s) and new ones (%s) exist: remove the ones you do not need "+
			"(docker volume rm ...), then run compose up again", strings.Join(old, " "), strings.Join(current, " "))
	}
	prefix := deploy.LegacyComposeProject + "_"
	// All checks before the old stack stops: a refusal leaves it running.
	for _, v := range old {
		if !strings.HasPrefix(v, prefix) {
			return nil, fmt.Errorf("volume %s of the old stack has an own name: move its data by hand", v)
		}
		target := deploy.ComposeProject + "_" + strings.TrimPrefix(v, prefix)
		if _, err := s.Run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"volume", "inspect", target}, Quiet: true}); err == nil {
			return nil, fmt.Errorf("volume %s exists already (not of this stack): remove or rename it, then run compose up again", target)
		}
	}
	img, err := copyImage(s.Dir)
	if err != nil {
		return nil, err
	}
	fmt.Fprintf(log, "-> moving the data of the compose project %s to %s\n", deploy.LegacyComposeProject, deploy.ComposeProject)
	if _, err := s.Run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"compose", "--project-name",
		deploy.LegacyComposeProject, "down", "--remove-orphans"}}); err != nil {
		return nil, fmt.Errorf("stop the old stack: %w", err)
	}
	var copied, created []string
	// A failed copy takes its new volumes back: compose up can try again.
	undo := func() {
		if len(created) > 0 {
			_, _ = s.Run.Run(context.WithoutCancel(ctx), deploy.Cmd{Name: docker, Args: append([]string{"volume", "rm"}, created...)})
		}
	}
	for _, v := range old {
		name := strings.TrimPrefix(v, prefix)
		target := deploy.ComposeProject + "_" + name
		// The labels let compose take the volume as its own.
		if _, err := s.Run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"volume", "create",
			"--label", "com.docker.compose.project=" + deploy.ComposeProject,
			"--label", "com.docker.compose.volume=" + name, target}}); err != nil {
			undo()
			return nil, fmt.Errorf("create volume %s: %w", target, err)
		}
		created = append(created, target)
		if _, err := s.Run.Run(ctx, deploy.Cmd{Name: docker, Args: []string{"run", "--rm", "--network", "none",
			"-v", v + ":/from:ro", "-v", target + ":/to", "--entrypoint", "sh", img, "-c", "cp -a /from/. /to/"}}); err != nil {
			undo()
			return nil, fmt.Errorf("copy volume %s to %s: %w", v, target, err)
		}
		copied = append(copied, v)
		fmt.Fprintf(log, "   %s -> %s\n", v, target)
	}
	return copied, nil
}

// removeVolumes deletes the old volumes once the stack runs on the copies.
func removeVolumes(ctx context.Context, run deploy.Runner, docker string, vols []string, log io.Writer) {
	if len(vols) == 0 {
		return
	}
	if _, err := run.Run(ctx, deploy.Cmd{Name: docker, Args: append([]string{"volume", "rm"}, vols...)}); err != nil {
		fmt.Fprintf(log, "the old volumes stay (%v): remove them with docker volume rm %s\n", err, strings.Join(vols, " "))
		return
	}
	fmt.Fprintln(log, "-> old volumes removed:", strings.Join(vols, " "))
}
