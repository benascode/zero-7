package deploy

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"math"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ScaleRule bounds the replicas of one compose service.
type ScaleRule struct {
	Service  string
	Min, Max int
}

// DefaultScaleRules cover the stateless services of the compose stack. Data services
// (postgres, nats), Caddy and the static till app stay at one replica.
var DefaultScaleRules = []ScaleRule{
	{Service: "api", Min: 1, Max: 4},
	{Service: "shop", Min: 1, Max: 4},
	{Service: "worker", Min: 1, Max: 2},
	{Service: "inventory", Min: 1, Max: 3},
	{Service: "pos", Min: 1, Max: 3},
	{Service: "notification", Min: 1, Max: 2},
}

// Autoscaler adjusts the replicas of the compose stack to CPU load, like a
// HorizontalPodAutoscaler on a single host: it scales up at once and scales down one
// replica at a time after the load stayed low for ScaleDownAfter.
//
// Load is measured in percent of one CPU core per replica: Node.js runs JavaScript on
// one core per process, so a replica near 100 % is saturated whatever the host size.
type Autoscaler struct {
	Run     Runner
	Docker  string
	Dir     string // docker-compose
	EnvFile string // default: <Dir>/.env
	Rules   []ScaleRule
	// TargetCPU is the desired average load per replica in percent of one core.
	TargetCPU      float64
	ScaleDownAfter time.Duration
	Interval       time.Duration
	Log            io.Writer
	// Now is replaced in tests.
	Now func() time.Time

	lowSince map[string]time.Time
}

// container is one running replica of a compose service.
type container struct {
	id, service, image string
}

// Desired returns the replica count for the measured average load, bounded by the
// rule. Within 10 % of the target nothing changes (same tolerance as the HPA).
func Desired(current int, avgCPU, target float64, r ScaleRule) int {
	if current < 1 || target <= 0 {
		return max(current, r.Min)
	}
	ratio := avgCPU / target
	want := current
	if math.Abs(ratio-1) > 0.1 {
		want = int(math.Ceil(float64(current) * ratio))
	}
	return min(max(want, r.Min), r.Max)
}

// Watch runs Step every Interval until ctx ends. Failed steps are logged and retried.
func (a *Autoscaler) Watch(ctx context.Context) error {
	if err := a.CheckSettings(); err != nil {
		return err
	}
	interval := a.Interval
	if interval <= 0 {
		interval = 30 * time.Second
	}
	fmt.Fprintf(a.Log, "autoscale: every %s, target %.0f%% of a core per replica\n", interval, a.target())
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		if err := a.Step(ctx); err != nil && ctx.Err() == nil {
			fmt.Fprintln(a.Log, "autoscale:", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
		}
	}
}

// Step measures the load once and scales the services that need it.
func (a *Autoscaler) Step(ctx context.Context) error {
	unlock, err := lockStack(a.Dir)
	if err != nil {
		return err
	}
	defer unlock()
	if CertPending(a.Dir) {
		fmt.Fprintln(a.Log, "autoscale: new TLS certificate not deployed yet; scaling paused until zero7ctl deploy compose")
		return nil
	}

	running, err := runningContainers(ctx, a.Run, a.Docker)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(running))
	for _, c := range running {
		if a.rule(c.service) != nil {
			ids = append(ids, c.id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	cpu, err := containerCPU(ctx, a.Run, a.Docker, ids)
	if err != nil {
		return err
	}
	now := time.Now
	if a.Now != nil {
		now = a.Now
	}
	if a.lowSince == nil {
		a.lowSince = map[string]time.Time{}
	}
	wait := a.ScaleDownAfter
	if wait <= 0 {
		wait = 5 * time.Minute
	}
	for _, r := range a.Rules {
		var sum float64
		var n int
		var image string
		for _, c := range running {
			if c.service != r.Service {
				continue
			}
			image = c.image
			if v, ok := cpu[c.id]; ok {
				sum += v
				n++
			}
		}
		if n == 0 {
			continue
		}
		current := countService(running, r.Service)
		want := Desired(current, sum/float64(n), a.target(), r)
		switch {
		case want > current:
			delete(a.lowSince, r.Service)
		case want < current:
			since, ok := a.lowSince[r.Service]
			if !ok {
				a.lowSince[r.Service] = now()
				continue
			}
			if now().Sub(since) < wait {
				continue
			}
			want = current - 1
			delete(a.lowSince, r.Service)
		default:
			delete(a.lowSince, r.Service)
			continue
		}
		fmt.Fprintf(a.Log, "autoscale: %s %d -> %d (avg %.0f%%)\n", r.Service, current, want, sum/float64(n))
		if err := a.scale(ctx, r.Service, want, image); err != nil {
			return err
		}
	}
	return nil
}

func (a *Autoscaler) scale(ctx context.Context, service string, replicas int, image string) error {
	rel, err := releaseOf(image)
	if err != nil {
		return err
	}
	// A started scale step finishes even when the service is stopped (systemd waits up
	// to TimeoutStopSec): an interrupted `compose up` can leave a replica half created.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Minute)
	defer cancel()
	args := append(composeBase(a.Dir, a.envFile()), "up", "--detach", "--no-deps", "--no-recreate",
		"--wait", "--scale", fmt.Sprintf("%s=%d", service, replicas), service)
	out, err := a.Run.Run(ctx, Cmd{Name: a.Docker, Args: args,
		Env: rel.Env()})
	if len(out) > 0 {
		_, _ = a.Log.Write(out)
	}
	return err
}

// CheckSettings requires the private settings file that `docker compose up` needs.
func (a *Autoscaler) CheckSettings() error { return CheckEnvFile(a.envFile()) }

func (a *Autoscaler) rule(service string) *ScaleRule {
	i := slices.IndexFunc(a.Rules, func(r ScaleRule) bool { return r.Service == service })
	if i < 0 {
		return nil
	}
	return &a.Rules[i]
}

func (a *Autoscaler) target() float64 {
	if a.TargetCPU <= 0 {
		return 70
	}
	return a.TargetCPU
}

func (a *Autoscaler) envFile() string {
	if a.EnvFile != "" {
		return a.EnvFile
	}
	return filepath.Join(a.Dir, ".env")
}

func composeBase(dir, env string) []string {
	args := []string{"compose", "--project-name", ComposeProject, "--project-directory", dir,
		"--env-file", env, "-f", filepath.Join(dir, "compose.yml")}
	// Always for a localhost stack: compose fails when the file is missing, nothing gets published.
	if IsLocalStack(env) {
		args = append(args, "-f", filepath.Join(dir, LocalhostOverride))
	}
	return args
}

// LocalhostOverride binds Caddy to the loopback address; used when every host of the stack
// ends in .localhost (zero7ctl compose init --domain localhost).
const LocalhostOverride = "compose.localhost.yml"

// IsLocalStack reports whether all hosts in the settings file end in .localhost.
func IsLocalStack(envFile string) bool {
	env, err := ReadEnv(envFile)
	if err != nil {
		return false
	}
	for _, k := range []string{"SHOP_HOST", "API_HOST", "POS_HOST"} {
		if !IsLocalHost(env[k]) {
			return false
		}
	}
	return true
}

// IsLocalHost reports whether host is localhost or a name below it (browsers resolve these to the loopback address).
func IsLocalHost(host string) bool {
	return host == "localhost" || strings.HasSuffix(host, ".localhost")
}

// runningContainers lists the running containers of the production compose project.
func runningContainers(ctx context.Context, run Runner, docker string) ([]container, error) {
	out, err := run.Run(ctx, Cmd{Name: docker, Args: []string{"ps", "--no-trunc",
		"--filter", "label=com.docker.compose.project=" + ComposeProject, "--filter", "status=running",
		"--format", `{{.ID}}	{{.Label "com.docker.compose.service"}}	{{.Image}}`}})
	if err != nil {
		return nil, err
	}
	var cs []container
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Split(sc.Text(), "\t")
		if len(f) == 3 && f[0] != "" && f[1] != "" {
			cs = append(cs, container{id: f[0], service: f[1], image: f[2]})
		}
	}
	return cs, sc.Err()
}

// containerCPU returns the CPU load of each container in percent of one core.
// Containers that report no value yet (just started) are left out.
func containerCPU(ctx context.Context, run Runner, docker string, ids []string) (map[string]float64, error) {
	args := append([]string{"stats", "--no-stream", "--no-trunc", "--format", "{{.ID}}\t{{.CPUPerc}}"}, ids...)
	out, err := run.Run(ctx, Cmd{Name: docker, Args: args})
	if err != nil {
		return nil, err
	}
	cpu := map[string]float64{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		id, perc, ok := strings.Cut(sc.Text(), "\t")
		if !ok {
			continue
		}
		v, err := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(perc), "%"), 64)
		if err != nil {
			continue
		}
		cpu[id] = v
	}
	return cpu, sc.Err()
}

func countService(cs []container, service string) int {
	n := 0
	for _, c := range cs {
		if c.service == service {
			n++
		}
	}
	return n
}

// releaseOf splits "<registry>/zero7-<app>:<tag>[@<digest>]" back into the release it
// came from, so new replicas run exactly the image of the running ones.
func releaseOf(image string) (Release, error) {
	name, digest, pinned := strings.Cut(image, "@")
	slash := strings.LastIndex(name, "/")
	colon := strings.LastIndex(name, ":")
	if slash < 0 || colon < slash {
		return Release{}, fmt.Errorf("image %q has no registry or tag", image)
	}
	rel := Release{Registry: name[:slash], Tag: name[colon+1:]}
	if pinned {
		rel.Digests = map[string]string{name[slash+1 : colon]: digest}
	}
	return rel, rel.Validate()
}

// scaleArgs keeps the current replica counts on a deploy: a release during a sale
// must not drop the stack back to one replica per service. The counts are kept as
// they are; limits belong to the autoscaler, which may run with its own --max.
func scaleArgs(ctx context.Context, run Runner, docker string, rules []ScaleRule) ([]string, error) {
	running, err := runningContainers(ctx, run, docker)
	if err != nil {
		return nil, err
	}
	var args []string
	for _, r := range rules {
		if n := countService(running, r.Service); n > 1 {
			args = append(args, "--scale", fmt.Sprintf("%s=%d", r.Service, n))
		}
	}
	return args, nil
}
