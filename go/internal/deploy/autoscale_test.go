package deploy

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDesired(t *testing.T) {
	r := ScaleRule{Service: "api", Min: 1, Max: 4}
	for _, tc := range []struct {
		current int
		cpu     float64
		want    int
	}{
		{1, 70, 1},   // on target
		{1, 75, 1},   // within tolerance
		{1, 140, 2},  // double load
		{2, 200, 4},  // saturated: capped by Max
		{3, 10, 1},   // idle: down to the minimum
		{2, 40, 2},   // ceil(2*40/70) = 2
		{0, 300, 1},  // nothing measured: at least Min
		{4, 300, 4},  // already at Max
		{1, 1000, 4}, // spike
	} {
		if got := Desired(tc.current, tc.cpu, 70, r); got != tc.want {
			t.Errorf("Desired(%d, %.0f) = %d, want %d", tc.current, tc.cpu, got, tc.want)
		}
	}
}

func TestReleaseOf(t *testing.T) {
	rel, err := releaseOf("ghcr.io/benascode/zero-7/zero7-api:3f2a9c1")
	if err != nil || rel.Registry != "ghcr.io/benascode/zero-7" || rel.Tag != "3f2a9c1" {
		t.Errorf("releaseOf = %+v, %v", rel, err)
	}
	for _, bad := range []string{"zero7-api:abc", "ghcr.io/x/zero7-api", "sha256:0123", "r/zero7-api:latest"} {
		if _, err := releaseOf(bad); err == nil {
			t.Errorf("releaseOf(%q): want error", bad)
		}
	}
}

// scriptedRunner answers docker ps and docker stats from fixed text.
type scriptedRunner struct {
	ps, stats string
	calls     []Cmd
}

func (s *scriptedRunner) Run(_ context.Context, c Cmd) ([]byte, error) {
	s.calls = append(s.calls, c)
	switch c.Args[0] {
	case "ps":
		return []byte(s.ps), nil
	case "stats":
		return []byte(s.stats), nil
	}
	return nil, nil
}

func (s *scriptedRunner) ups() []string {
	var out []string
	for _, c := range s.calls {
		if c.Args[0] == "compose" {
			out = append(out, c.String()+" "+strings.Join(c.Env, " "))
		}
	}
	return out
}

func TestAutoscalerStep(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".env"), "")
	now := time.Date(2026, 11, 27, 10, 0, 0, 0, time.UTC)
	run := &scriptedRunner{
		ps: "a1\tapi\tr/zero7-api:v1\ns1\tshop\tr/zero7-shop:v1\ns2\tshop\tr/zero7-shop:v1\n" +
			"p1\tpostgres\tpostgres:19\n",
		stats: "a1\t150.5%\ns1\t5%\ns2\t--\n",
	}
	a := &Autoscaler{Run: run, Docker: "docker", Dir: dir, Rules: DefaultScaleRules,
		Log: &bytes.Buffer{}, Now: func() time.Time { return now }}

	if err := a.Step(context.Background()); err != nil {
		t.Fatal(err)
	}
	ups := run.ups()
	if len(ups) != 1 || !strings.Contains(ups[0], "--no-recreate --wait --scale api=3 api") ||
		!strings.Contains(ups[0], "ZERO7_REGISTRY=r ZERO7_TAG=v1") {
		t.Fatalf("first step: %v", ups)
	}
	for _, c := range run.calls {
		if c.Args[0] == "stats" && strings.Contains(c.String(), "p1") {
			t.Error("measured a service without a rule")
		}
	}

	// Shop is idle but scales down only after five minutes of low load, one at a time.
	run.calls = nil
	run.ps = "s1\tshop\tr/zero7-shop:v1\ns2\tshop\tr/zero7-shop:v1\ns3\tshop\tr/zero7-shop:v1\n"
	run.stats = "s1\t1%\ns2\t2%\ns3\t1%\n"
	if err := a.Step(context.Background()); err != nil || len(run.ups()) != 0 {
		t.Fatalf("scaled down at once: %v %v", run.ups(), err)
	}
	now = now.Add(4 * time.Minute)
	if err := a.Step(context.Background()); err != nil || len(run.ups()) != 0 {
		t.Fatalf("scaled down before the window: %v %v", run.ups(), err)
	}
	now = now.Add(time.Minute)
	if err := a.Step(context.Background()); err != nil {
		t.Fatal(err)
	}
	if ups := run.ups(); len(ups) != 1 || !strings.Contains(ups[0], "--scale shop=2 shop") {
		t.Fatalf("scale down: %v", ups)
	}

	// A load peak in between resets the window.
	run.calls = nil
	if err := a.Step(context.Background()); err != nil || len(run.ups()) != 0 {
		t.Fatal("window not restarted")
	}
	run.stats = "s1\t90%\ns2\t90%\ns3\t90%\n"
	if err := a.Step(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, low := a.lowSince["shop"]; low {
		t.Error("low-load timer survived a peak")
	}
}

func TestAutoscalerWatchNeedsPrivateEnv(t *testing.T) {
	a := &Autoscaler{Dir: t.TempDir(), Log: &bytes.Buffer{}}
	if err := a.Watch(context.Background()); err == nil {
		t.Error("want error without settings file")
	}
}

func TestAutoscalerPausesWhileACertificateIsNotDeployed(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, ".env"), "")
	now := time.Date(2026, 11, 27, 10, 0, 0, 0, time.UTC)
	if _, err := RenewServerTLS(dir, false, now); err != nil {
		t.Fatal(err)
	}
	if CertPending(dir) {
		t.Fatal("pending before any deploy recorded a certificate")
	}
	digest, err := tlsDigest(filepath.Join(dir, "tls"))
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(dir, "tls", deployedCertFile), digest+"\n")
	if CertPending(dir) {
		t.Fatal("pending although the deployed certificate is on disk")
	}
	if _, err := RenewServerTLS(dir, true, now); err != nil {
		t.Fatal(err)
	}
	if !CertPending(dir) {
		t.Fatal("a forced renewal must be pending until the next deploy")
	}
	// Also when only the CA changed (renewal interrupted before the certificate).
	writeFile(t, filepath.Join(dir, "tls", deployedCertFile), digest+"\n")
	if !CertPending(dir) {
		t.Fatal("a new CA alone must be pending")
	}
	run := &scriptedRunner{ps: "a1\tapi\tr/zero7-api:v1\n", stats: "a1\t300%\n"}
	log := &bytes.Buffer{}
	a := &Autoscaler{Run: run, Docker: "docker", Dir: dir, Rules: DefaultScaleRules, Log: log,
		Now: func() time.Time { return now }}
	if err := a.Step(context.Background()); err != nil || len(run.calls) != 0 {
		t.Fatalf("scaled with a pending certificate: %v %v", run.calls, err)
	}
	if !strings.Contains(log.String(), "scaling paused") {
		t.Errorf("log: %q", log.String())
	}
}
