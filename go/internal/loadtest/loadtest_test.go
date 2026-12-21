package loadtest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fakeStack answers like the shop and the shop API; failCart makes the cart fail.
func fakeStack(t *testing.T, failCart bool) (*httptest.Server, *atomic.Int64) {
	t.Helper()
	var carts atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/shop-api" {
			if r.URL.Path == "/de" || r.URL.Path == "/en" || r.URL.Path == "/fr" || r.URL.Path == "/it" {
				_, _ = w.Write([]byte("<html></html>"))
				return
			}
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("vendure-token") != ShopChannelToken {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var req struct {
			Query string `json:"query"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		switch {
		case strings.Contains(req.Query, "products(options"):
			_, _ = w.Write([]byte(`{"data":{"products":{"items":[{"slug":"body","variants":[{"id":"1"}]},{"slug":"empty","variants":[]}]}}}`))
		case strings.Contains(req.Query, "addItemToOrder"):
			carts.Add(1)
			// Plain-HTTP test server: a Secure cookie would never come back.
			http.SetCookie(w, &http.Cookie{Name: "session", Value: "x", HttpOnly: true, SameSite: http.SameSiteLaxMode}) //nolint:gosec // see above
			if failCart {
				_, _ = w.Write([]byte(`{"data":{"addItemToOrder":{"__typename":"InsufficientStockError","errorCode":"INSUFFICIENT_STOCK_ERROR"}}}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":{"addItemToOrder":{"__typename":"Order"}}}`))
		case strings.Contains(req.Query, "activeOrder"):
			if _, err := r.Cookie("session"); err != nil {
				_, _ = w.Write([]byte(`{"errors":[{"message":"no session"}]}`))
				return
			}
			_, _ = w.Write([]byte(`{"data":{"activeOrder":{"code":"A","lines":[{"quantity":1}]}}}`))
		case strings.Contains(req.Query, "product(slug"):
			_, _ = w.Write([]byte(`{"data":{"product":{"id":"1"}}}`))
		default:
			_, _ = w.Write([]byte(`{"data":{}}`))
		}
	}))
	t.Cleanup(srv.Close)
	return srv, &carts
}

func config(url string) Config {
	return Config{ShopURL: url, APIURL: url, Rate: 40, Ramp: 300 * time.Millisecond, Duration: 1500 * time.Millisecond,
		CartShare: 1, MaxInFlight: 100, Timeout: 5 * time.Second, P95: time.Second, MaxErrorRate: 0.01}
}

func TestRunWithinBudget(t *testing.T) {
	srv, carts := fakeStack(t, false)
	var log bytes.Buffer
	stats, err := Run(context.Background(), config(srv.URL), &log)
	if err != nil {
		t.Fatalf("Run: %v\n%s", err, log.String())
	}
	sums := stats.Summaries()
	total := sums[len(sums)-1]
	// Ramp from 4/s to 40/s: roughly 50 visitors with five requests each.
	if total.Requests < 100 || total.Errors != 0 {
		t.Errorf("total = %+v", total)
	}
	if carts.Load() == 0 {
		t.Error("no cart requests")
	}
	if len(sums) != 6 {
		t.Errorf("steps = %d, want 5 + total", len(sums))
	}
	if !strings.Contains(log.String(), "1 products") {
		t.Errorf("catalogue log: %s", log.String())
	}
	var rep bytes.Buffer
	stats.Report(&rep)
	for _, w := range []string{"api: add to cart", "shop: home", "throughput:", "dropped visitors: 0"} {
		if !strings.Contains(rep.String(), w) {
			t.Errorf("report lacks %q:\n%s", w, rep.String())
		}
	}
}

func TestRunErrorBudget(t *testing.T) {
	srv, _ := fakeStack(t, true)
	stats, err := Run(context.Background(), config(srv.URL), &bytes.Buffer{})
	if !errors.Is(err, ErrBudget) {
		t.Fatalf("err = %v, want ErrBudget", err)
	}
	var rep bytes.Buffer
	stats.Report(&rep)
	if !strings.Contains(rep.String(), "graphql: error result") {
		t.Errorf("report:\n%s", rep.String())
	}
}

func TestRunDropsBeyondMaxInFlight(t *testing.T) {
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/shop-api" {
			_, _ = w.Write([]byte(`{"data":{"products":{"items":[{"slug":"a","variants":[{"id":"1"}]}]}}}`))
			return
		}
		time.Sleep(time.Second)
	}))
	t.Cleanup(slow.Close)
	cfg := config(slow.URL)
	cfg.MaxInFlight = 2
	stats, err := Run(context.Background(), cfg, &bytes.Buffer{})
	if !errors.Is(err, ErrBudget) || stats.Dropped() == 0 {
		t.Errorf("err = %v, dropped = %d", err, stats.Dropped())
	}
}

func TestRunNeedsCatalogue(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"products":{"items":[]}}}`))
	}))
	t.Cleanup(srv.Close)
	if _, err := Run(context.Background(), config(srv.URL), &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "no products") {
		t.Errorf("err = %v", err)
	}
}

func TestValidate(t *testing.T) {
	good := config("https://www.example.ch")
	if err := good.Validate(); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(*Config){
		"scheme":     func(c *Config) { c.ShopURL = "ftp://x" },
		"userinfo":   func(c *Config) { c.APIURL = "https://u:p@api.example.ch" },
		"rate":       func(c *Config) { c.Rate = 0 },
		"ramp":       func(c *Config) { c.Ramp = c.Duration },
		"cart":       func(c *Config) { c.CartShare = 1.5 },
		"inflight":   func(c *Config) { c.MaxInFlight = 0 },
		"errors":     func(c *Config) { c.MaxErrorRate = -1 },
		"connect-to": func(c *Config) { c.ConnectTo = "127.0.0.1" },
	} {
		c := good
		mut(&c)
		if err := c.Validate(); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestRateAndPercentile(t *testing.T) {
	c := Config{Rate: 100, Ramp: 10 * time.Second}
	if got := c.rateAt(0); got != 10 {
		t.Errorf("start rate = %v", got)
	}
	if got := c.rateAt(20 * time.Second); got != 100 {
		t.Errorf("peak rate = %v", got)
	}
	ds := make([]time.Duration, 100)
	for i := range ds {
		ds[i] = time.Duration(i+1) * time.Millisecond
	}
	if percentile(ds, 50) != 50*time.Millisecond || percentile(ds, 95) != 95*time.Millisecond || percentile(ds[:1], 99) != time.Millisecond {
		t.Error("percentile")
	}
}

func TestShopAPIRejectsEmptyAnswers(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":null}`))
	}))
	t.Cleanup(srv.Close)
	var data json.RawMessage
	if err := shopAPI(context.Background(), srv.Client(), srv.URL, `{x}`, nil, &data); err == nil {
		t.Fatal("null data accepted")
	}
}
