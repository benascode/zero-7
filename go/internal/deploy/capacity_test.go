package deploy

import (
	"strings"
	"testing"
)

func TestMeasureCapacity(t *testing.T) {
	const manifests = `apiVersion: apps/v1
kind: Deployment
metadata: { name: shop }
spec:
  strategy: { type: RollingUpdate, rollingUpdate: { maxUnavailable: 0 } }
  template:
    spec:
      containers:
        - resources: { requests: { cpu: 200m, memory: 384Mi } }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: app }
spec:
  replicas: 2
  strategy: { rollingUpdate: { maxSurge: 1 } }
  template:
    spec:
      containers:
        - resources: { requests: { cpu: 25m, memory: 32Mi } }
---
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: s3 }
spec:
  template:
    spec:
      initContainers:
        - resources: { requests: { cpu: '1', memory: 16Mi } }
      containers:
        - resources: { requests: { cpu: 100m, memory: 256Mi } }
  volumeClaimTemplates:
    - spec: { resources: { requests: { storage: 2Gi } } }
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: shop }
spec:
  scaleTargetRef: { kind: Deployment, name: shop }
  minReplicas: 1
  maxReplicas: 5
---
apiVersion: batch/v1
kind: CronJob
metadata: { name: backup }
spec:
  jobTemplate:
    spec:
      template:
        spec:
          containers:
            - resources: { requests: { cpu: 50m, memory: 64Mi } }
---
apiVersion: batch/v1
kind: CronJob
metadata: { name: restore }
spec:
  suspend: true
  jobTemplate: { spec: { template: { spec: { containers: [ { resources: { requests: { cpu: '2', memory: 1Gi } } } ] } } } }
---
apiVersion: batch/v1
kind: Job
metadata: { name: migrate }
spec:
  parallelism: 2
  template: { spec: { containers: [ { resources: { limits: { cpu: 100m, memory: 128Mi } } } ] } }
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata: { name: db }
spec:
  instances: 2
  storage: { size: 1Gi }
  resources: { requests: { cpu: 250m, memory: 512Mi } }
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: backup }
spec: { resources: { requests: { storage: 512Mi } } }
`
	c, err := MeasureCapacity([]byte(manifests))
	if err != nil {
		t.Fatal(err)
	}
	want := []Workload{
		{Kind: "Deployment", Name: "app", Pod: Resources{25, 32 << 20}, Min: 2, Max: 2, Surge: 1},
		{Kind: "Cluster", Name: "db", Pod: Resources{250, 512 << 20}, Min: 2, Max: 2},
		{Kind: "StatefulSet", Name: "s3", Pod: Resources{1000, 256 << 20}, Min: 1, Max: 1},
		// 25 % of 5 pods, rounded up
		{Kind: "Deployment", Name: "shop", Pod: Resources{200, 384 << 20}, Min: 1, Max: 5, Surge: 2},
	}
	if len(c.Workloads) != len(want) {
		t.Fatalf("workloads: %+v", c.Workloads)
	}
	for i := range want {
		if c.Workloads[i] != want[i] {
			t.Errorf("workload %d: got %+v, want %+v", i, c.Workloads[i], want[i])
		}
	}
	if c.Scheduled != (Resources{50, 64 << 20}) || c.Jobs != (Resources{200, 256 << 20}) || c.Storage != 4<<30+512<<20 {
		t.Errorf("jobs %+v scheduled %+v storage %d", c.Jobs, c.Scheduled, c.Storage)
	}
	minimum, peak := c.Totals()
	if minimum != (Resources{50 + 500 + 1000 + 200, (64 + 1024 + 256 + 384) << 20}) {
		t.Errorf("minimum %+v", minimum)
	}
	// running at maximum, the larger of rollout surge (app 1, shop 2: 425m, 800Mi) and the
	// release jobs (2 pods requesting their limits: 200m, 256Mi), and the scheduled backup
	if peak != (Resources{50 + 500 + 1000 + 1000 + 425 + 50, (64 + 1024 + 256 + 5*384 + 800 + 64) << 20}) {
		t.Errorf("peak %+v", peak)
	}
	var b strings.Builder
	if err := WriteCapacity(&b, c); err != nil || !strings.Contains(b.String(), "Deployment/shop  200m") {
		t.Errorf("table:\n%s %v", b.String(), err)
	}
}

func TestQuantity(t *testing.T) {
	for in, want := range map[string]int64{"": 0, "2": 2, "64Mi": 64 << 20, "5Gi": 5 << 30, "1k": 1000, "1.5Gi": 3 << 29, "0.1": 1} {
		if got, err := quantity(in); err != nil || got != want {
			t.Errorf("quantity %q: %d %v", in, got, err)
		}
	}
	for in, want := range map[string]int64{"250m": 250, "0.5": 500, "2": 2000, "1.25": 1250} {
		if got, err := milli(in); err != nil || got != want {
			t.Errorf("milli %q: %d %v", in, got, err)
		}
	}
	for _, in := range []string{"1e3", "-1", "x", "1Xi"} {
		if _, err := milli(in); err == nil {
			t.Errorf("%q accepted", in)
		}
	}
	if got := mebi(1e9); got != "954Mi" { // 1G is 953.67Mi: rounded up
		t.Errorf("mebi(1G) = %s", got)
	}
}
