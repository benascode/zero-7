package loadtest

import (
	"fmt"
	"io"
	"slices"
	"sort"
	"sync"
	"text/tabwriter"
	"time"
)

// Stats collects the latencies and errors of a run, per step.
type Stats struct {
	Start, End time.Time

	mu      sync.Mutex
	steps   map[string]*step
	dropped int
	errors  map[string]int // first errors by message, for the report
}

type step struct {
	durations []time.Duration
	errors    int
}

// Summary is the result of one step (or of all steps, Name "total").
type Summary struct {
	Name          string
	Requests      int
	Errors        int
	P50, P95, P99 time.Duration
	Max           time.Duration
}

// NewStats returns empty statistics.
func NewStats() *Stats {
	return &Stats{steps: map[string]*step{}, errors: map[string]int{}}
}

// record stores one request and reports whether it succeeded.
func (s *Stats) record(name string, d time.Duration, err error) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := s.steps[name]
	if st == nil {
		st = &step{}
		s.steps[name] = st
	}
	st.durations = append(st.durations, d)
	if err != nil {
		st.errors++
		if len(s.errors) < 20 || s.errors[err.Error()] > 0 {
			s.errors[err.Error()]++
		}
		return false
	}
	return true
}

func (s *Stats) drop() {
	s.mu.Lock()
	s.dropped++
	s.mu.Unlock()
}

// Dropped returns the visitors not started because MaxInFlight was reached.
func (s *Stats) Dropped() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.dropped
}

// Summaries returns one line per step (sorted by name) and the total last.
func (s *Stats) Summaries() []Summary {
	s.mu.Lock()
	defer s.mu.Unlock()
	names := make([]string, 0, len(s.steps))
	for n := range s.steps {
		names = append(names, n)
	}
	sort.Strings(names)
	var all []time.Duration
	total := Summary{Name: "total"}
	out := make([]Summary, 0, len(names)+1)
	for _, n := range names {
		st := s.steps[n]
		out = append(out, summarize(n, st.durations, st.errors))
		all = append(all, st.durations...)
		total.Errors += st.errors
	}
	return append(out, summarize("total", all, total.Errors))
}

func summarize(name string, ds []time.Duration, errs int) Summary {
	sorted := slices.Clone(ds)
	slices.Sort(sorted)
	sum := Summary{Name: name, Requests: len(sorted), Errors: errs}
	if len(sorted) > 0 {
		sum.P50, sum.P95, sum.P99 = percentile(sorted, 50), percentile(sorted, 95), percentile(sorted, 99)
		sum.Max = sorted[len(sorted)-1]
	}
	return sum
}

// percentile uses the nearest-rank method on sorted durations.
func percentile(sorted []time.Duration, p int) time.Duration {
	rank := (p*len(sorted) + 99) / 100
	return sorted[max(rank, 1)-1]
}

// Exceeds reports whether the run broke the p95 or the error budget, or dropped visitors.
func (s *Stats) Exceeds(p95 time.Duration, maxErrorRate float64) bool {
	t := s.Summaries()
	total := t[len(t)-1]
	if total.Requests == 0 {
		return true
	}
	return (p95 > 0 && total.P95 > p95) ||
		float64(total.Errors)/float64(total.Requests) > maxErrorRate ||
		s.Dropped() > 0
}

// Report writes the result table and the most frequent errors.
func (s *Stats) Report(w io.Writer) {
	tw := tabwriter.NewWriter(w, 2, 4, 2, ' ', tabwriter.AlignRight)
	fmt.Fprintln(tw, "step\trequests\terrors\tp50\tp95\tp99\tmax\t")
	for _, x := range s.Summaries() {
		fmt.Fprintf(tw, "%s\t%d\t%d\t%s\t%s\t%s\t%s\t\n", x.Name, x.Requests, x.Errors,
			ms(x.P50), ms(x.P95), ms(x.P99), ms(x.Max))
	}
	_ = tw.Flush()
	t := s.Summaries()
	if secs := s.End.Sub(s.Start).Seconds(); secs > 0 {
		fmt.Fprintf(w, "throughput: %.1f requests/s over %s, dropped visitors: %d\n",
			float64(t[len(t)-1].Requests)/secs, s.End.Sub(s.Start).Round(time.Second), s.Dropped())
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	msgs := make([]string, 0, len(s.errors))
	for m := range s.errors {
		msgs = append(msgs, m)
	}
	slices.SortFunc(msgs, func(a, b string) int { return s.errors[b] - s.errors[a] })
	for i, m := range msgs {
		if i == 5 {
			break
		}
		fmt.Fprintf(w, "error x%d: %s\n", s.errors[m], m)
	}
}

func ms(d time.Duration) string {
	return fmt.Sprintf("%dms", d.Milliseconds())
}
