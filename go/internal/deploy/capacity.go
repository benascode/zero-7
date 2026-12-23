package deploy

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strconv"
	"strings"
	"text/tabwriter"

	"go.yaml.in/yaml/v3"
)

// Resources are requests in millicores and bytes.
type Resources struct {
	CPU    int64 // millicores
	Memory int64 // bytes
}

func (r Resources) add(o Resources, n int64) Resources {
	return Resources{CPU: r.CPU + o.CPU*n, Memory: r.Memory + o.Memory*n}
}

// Workload is one Deployment or StatefulSet with the pod counts its autoscaler allows.
type Workload struct {
	Kind, Name string
	Pod        Resources // requests of one pod
	Min, Max   int64     // pods (without autoscaler both are the replicas)
	Surge      int64     // extra pods during a rolling update (Deployments)
}

// Capacity is what a configuration requests from a namespace quota.
type Capacity struct {
	Workloads []Workload
	Jobs      Resources // all Jobs of a release at once (database setup, migrations)
	Scheduled Resources // all CronJobs that are not suspended (backup), at any time
	Storage   int64     // bytes of all volume claims
}

// Totals returns the requests with every workload at its minimum, and an estimate of the peak of a
// release with every workload at its maximum: first the jobs run, then the rolling update
// adds its extra pods; a scheduled backup may run during either. Pods that are still
// terminating (preStop, grace period) come on top for a moment: leave some headroom. A quota
// below the peak refuses pods; the controllers retry, so a rollout takes longer, and the
// autoscalers cannot scale out.
func (c Capacity) Totals() (minimum, peak Resources) {
	var running, surge Resources
	for _, w := range c.Workloads {
		minimum = minimum.add(w.Pod, w.Min)
		running = running.add(w.Pod, w.Max)
		surge = surge.add(w.Pod, w.Surge)
	}
	return minimum, Resources{CPU: running.CPU + max(surge.CPU, c.Jobs.CPU) + c.Scheduled.CPU,
		Memory: running.Memory + max(surge.Memory, c.Jobs.Memory) + c.Scheduled.Memory}
}

// MeasureCapacity reads the rendered manifests of a target.
func MeasureCapacity(manifests []byte) (Capacity, error) {
	type container struct {
		Resources struct {
			Requests map[string]string `yaml:"requests"`
			Limits   map[string]string `yaml:"limits"`
		} `yaml:"resources"`
	}
	// Without a request Kubernetes takes the limit as the request.
	effective := func(ct container) (Resources, error) {
		r := map[string]string{}
		for _, k := range []string{"cpu", "memory"} {
			if v, ok := ct.Resources.Requests[k]; ok {
				r[k] = v
			} else {
				r[k] = ct.Resources.Limits[k]
			}
		}
		return requests(r)
	}
	type podSpec struct {
		InitContainers []container `yaml:"initContainers"`
		Containers     []container `yaml:"containers"`
	}
	type claim struct {
		Spec struct {
			Resources struct {
				Requests map[string]string `yaml:"requests"`
			} `yaml:"resources"`
		} `yaml:"spec"`
	}
	type object struct {
		Kind     string `yaml:"kind"`
		Metadata struct {
			Name string `yaml:"name"`
		} `yaml:"metadata"`
		Spec struct {
			Replicas  *int64 `yaml:"replicas"`
			Suspend   bool   `yaml:"suspend"`
			Instances int64  `yaml:"instances"` // CloudNativePG Cluster
			Storage   struct {
				Size string `yaml:"size"`
			} `yaml:"storage"`
			Strategy struct {
				Type          string `yaml:"type"`
				RollingUpdate struct {
					MaxSurge *string `yaml:"maxSurge"`
				} `yaml:"rollingUpdate"`
			} `yaml:"strategy"`
			Template struct {
				Spec podSpec `yaml:"spec"`
			} `yaml:"template"`
			Parallelism *int64 `yaml:"parallelism"` // Job
			JobTemplate struct {
				Spec struct {
					Parallelism *int64 `yaml:"parallelism"`
					Template    struct {
						Spec podSpec `yaml:"spec"`
					} `yaml:"template"`
				} `yaml:"spec"`
			} `yaml:"jobTemplate"`
			VolumeClaimTemplates []claim `yaml:"volumeClaimTemplates"`
			Resources            struct {
				Requests map[string]string `yaml:"requests"`
			} `yaml:"resources"`
			ScaleTargetRef struct {
				Kind string `yaml:"kind"`
				Name string `yaml:"name"`
			} `yaml:"scaleTargetRef"`
			MinReplicas *int64 `yaml:"minReplicas"`
			MaxReplicas int64  `yaml:"maxReplicas"`
		} `yaml:"spec"`
	}
	var (
		c       Capacity
		scalers = map[string][2]int64{}
		surges  = map[string]*string{}
		byKey   = map[string]int{}
	)
	// The effective request of a pod: its containers together, or its largest init
	// container if that asks for more (init containers run one after the other).
	podRequests := func(s podSpec) (Resources, error) {
		var sum, initMax Resources
		for _, ct := range s.Containers {
			r, err := effective(ct)
			if err != nil {
				return sum, err
			}
			sum = sum.add(r, 1)
		}
		for _, ct := range s.InitContainers {
			r, err := effective(ct)
			if err != nil {
				return sum, err
			}
			initMax.CPU, initMax.Memory = max(initMax.CPU, r.CPU), max(initMax.Memory, r.Memory)
		}
		return Resources{CPU: max(sum.CPU, initMax.CPU), Memory: max(sum.Memory, initMax.Memory)}, nil
	}
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	for {
		var o object
		err := dec.Decode(&o)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return c, fmt.Errorf("parse manifests: %w", err)
		}
		key := o.Kind + "/" + o.Metadata.Name
		switch o.Kind {
		case "Deployment", "StatefulSet":
			pod, err := podRequests(o.Spec.Template.Spec)
			if err != nil {
				return c, fmt.Errorf("%s: %w", key, err)
			}
			n := int64(1)
			if o.Spec.Replicas != nil {
				n = *o.Spec.Replicas
			}
			w := Workload{Kind: o.Kind, Name: o.Metadata.Name, Pod: pod, Min: n, Max: n}
			if o.Kind == "Deployment" && o.Spec.Strategy.Type != "Recreate" {
				s := "25%" // Kubernetes default
				if o.Spec.Strategy.RollingUpdate.MaxSurge != nil {
					s = *o.Spec.Strategy.RollingUpdate.MaxSurge
				}
				surges[key] = &s
			}
			for _, t := range o.Spec.VolumeClaimTemplates {
				b, err := quantity(t.Spec.Resources.Requests["storage"])
				if err != nil {
					return c, fmt.Errorf("%s: %w", key, err)
				}
				c.Storage += b * n
			}
			byKey[key] = len(c.Workloads)
			c.Workloads = append(c.Workloads, w)
		case "Cluster": // CloudNativePG: one pod and one volume per instance
			pod, err := requests(o.Spec.Resources.Requests)
			if err != nil {
				return c, fmt.Errorf("%s: %w", key, err)
			}
			b, err := quantity(o.Spec.Storage.Size)
			if err != nil {
				return c, fmt.Errorf("%s: %w", key, err)
			}
			c.Storage += b * o.Spec.Instances
			c.Workloads = append(c.Workloads, Workload{Kind: o.Kind, Name: o.Metadata.Name, Pod: pod,
				Min: o.Spec.Instances, Max: o.Spec.Instances})
		case "Job", "CronJob":
			if o.Spec.Suspend { // e.g. the restore, started by hand
				continue
			}
			s, sum, par := o.Spec.Template.Spec, &c.Jobs, o.Spec.Parallelism
			if o.Kind == "CronJob" {
				s, sum, par = o.Spec.JobTemplate.Spec.Template.Spec, &c.Scheduled, o.Spec.JobTemplate.Spec.Parallelism
			}
			pod, err := podRequests(s)
			if err != nil {
				return c, fmt.Errorf("%s: %w", key, err)
			}
			n := int64(1) // pods of a job at the same time
			if par != nil {
				n = *par
			}
			*sum = sum.add(pod, n)
		case "PersistentVolumeClaim":
			b, err := quantity(o.Spec.Resources.Requests["storage"])
			if err != nil {
				return c, fmt.Errorf("%s: %w", key, err)
			}
			c.Storage += b
		case "HorizontalPodAutoscaler":
			lo := int64(1)
			if o.Spec.MinReplicas != nil {
				lo = *o.Spec.MinReplicas
			}
			scalers[o.Spec.ScaleTargetRef.Kind+"/"+o.Spec.ScaleTargetRef.Name] = [2]int64{lo, o.Spec.MaxReplicas}
		}
	}
	for key, mm := range scalers {
		if i, ok := byKey[key]; ok {
			c.Workloads[i].Min, c.Workloads[i].Max = mm[0], mm[1]
		}
	}
	for key, s := range surges {
		w := &c.Workloads[byKey[key]]
		n, err := surgePods(*s, w.Max)
		if err != nil {
			return c, fmt.Errorf("%s maxSurge: %w", key, err)
		}
		w.Surge = n
	}
	sort.Slice(c.Workloads, func(i, j int) bool { return c.Workloads[i].Name < c.Workloads[j].Name })
	return c, nil
}

// surgePods: maxSurge as a number or a percentage of the replicas, rounded up.
func surgePods(s string, replicas int64) (int64, error) {
	if p, ok := strings.CutSuffix(s, "%"); ok {
		v, err := strconv.ParseFloat(p, 64)
		if err != nil {
			return 0, err
		}
		return int64(math.Ceil(v / 100 * float64(replicas))), nil
	}
	return strconv.ParseInt(s, 10, 64)
}

func requests(r map[string]string) (Resources, error) {
	cpu, err := milli(r["cpu"])
	if err != nil {
		return Resources{}, err
	}
	mem, err := quantity(r["memory"])
	if err != nil {
		return Resources{}, err
	}
	return Resources{CPU: cpu, Memory: mem}, nil
}

// quantity: a Kubernetes quantity in whole units (bytes), rounded up.
func quantity(s string) (int64, error) {
	m, err := milli(s)
	return (m + 999) / 1000, err
}

// milli parses a Kubernetes quantity (e.g. 250m, 0.5, 1Gi, 1G) into thousandths of its unit,
// rounded up: millicores for CPU. Exponents (1e3) are not used in the manifests.
func milli(s string) (int64, error) {
	if s == "" {
		return 0, nil
	}
	factor, number := 1000.0, s
	for _, u := range []struct {
		suffix string
		factor float64
	}{{"Ki", 1 << 10}, {"Mi", 1 << 20}, {"Gi", 1 << 30}, {"Ti", 1 << 40},
		{"k", 1e3}, {"M", 1e6}, {"G", 1e9}, {"T", 1e12}, {"m", 1e-3}} {
		if v, ok := strings.CutSuffix(s, u.suffix); ok {
			factor, number = u.factor*1000, v
			break
		}
	}
	f, err := strconv.ParseFloat(number, 64)
	if err != nil || f < 0 || math.IsInf(f, 0) || math.IsNaN(f) || strings.ContainsAny(number, "eE") {
		return 0, fmt.Errorf("quantity %q: not a plain decimal number with a unit", s)
	}
	return int64(math.Ceil(f*factor - 1e-9)), nil
}

// WriteCapacity prints the workloads and the totals to compare with a namespace quota.
func WriteCapacity(w io.Writer, c Capacity) error {
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprintln(tw, "WORKLOAD\tCPU/POD\tMEMORY/POD\tPODS (MIN-MAX)\tROLLOUT +PODS")
	for _, x := range c.Workloads {
		fmt.Fprintf(tw, "%s/%s\t%dm\t%s\t%d-%d\t%d\n", x.Kind, x.Name, x.Pod.CPU, mebi(x.Pod.Memory), x.Min, x.Max, x.Surge)
	}
	minimum, peak := c.Totals()
	fmt.Fprintf(tw, "\nrequests at minimum\t%dm\t%s\n", minimum.CPU, mebi(minimum.Memory))
	fmt.Fprintf(tw, "requests at maximum during a release (estimate)\t%dm\t%s\n", peak.CPU, mebi(peak.Memory))
	fmt.Fprintf(tw, "storage of all volume claims\t\t%s\n", mebi(c.Storage))
	return tw.Flush()
}

// mebi rounds up: a quota of the printed size holds the requests.
func mebi(b int64) string {
	if b >= 1<<30 && b%(1<<30) == 0 {
		return fmt.Sprintf("%dGi", b>>30)
	}
	return fmt.Sprintf("%dMi", (b+1<<20-1)>>20)
}
