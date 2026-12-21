// Package loadtest simulates the shop traffic of a peak sales day (Black Friday,
// Christmas) against a running zero-7 stack and checks latency and error budgets.
//
// The model is open: visitors arrive at a fixed rate whether or not earlier visitors
// are done, as on a real sale day. A slow system therefore builds up visitors in flight
// instead of quietly lowering the load.
package loadtest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/benascode/zero-7/go/internal/httpx"
)

// ShopChannelToken selects the public shop channel (ADR-0007).
const ShopChannelToken = "shop"

// Locales of the shop; visitors spread over them.
var Locales = []string{"de", "en", "fr", "it"}

// Config describes one run.
type Config struct {
	ShopURL string // e.g. https://www.example.ch
	APIURL  string // e.g. https://api.example.ch
	// Rate is the peak arrival rate in visitors per second, reached after Ramp.
	Rate     float64
	Ramp     time.Duration
	Duration time.Duration // total, including the ramp
	// CartShare is the part of visitors that put an item into the cart (0..1).
	CartShare float64
	// MaxInFlight caps concurrent visitors; arrivals beyond it count as dropped.
	MaxInFlight int
	Timeout     time.Duration // per request
	// Budgets: the run fails when exceeded.
	P95          time.Duration
	MaxErrorRate float64 // 0..1
	// ConnectTo dials this host:port for every request (test a node or a local stack
	// behind its public names), Insecure skips certificate checks (local CA only).
	ConnectTo string
	Insecure  bool
	// Transport is replaced in tests.
	Transport http.RoundTripper
}

// ErrBudget is returned when the run exceeded the latency or error budget.
var ErrBudget = errors.New("load test budget exceeded")

// Validate checks the configuration before any request is sent.
func (c Config) Validate() error {
	for name, raw := range map[string]string{"--shop-url": c.ShopURL, "--api-url": c.APIURL} {
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil {
			return fmt.Errorf("%s: want http(s)://host, got %q", name, raw)
		}
	}
	switch {
	case c.Rate <= 0 || c.Rate > 5000:
		return errors.New("--rate must be between 0 and 5000 visitors per second")
	case c.Duration < time.Second || c.Ramp < 0 || c.Ramp >= c.Duration:
		return errors.New("--duration must be at least 1s and longer than --ramp")
	case c.CartShare < 0 || c.CartShare > 1:
		return errors.New("--cart-share must be between 0 and 1")
	case c.MaxInFlight < 1:
		return errors.New("--max-in-flight must be at least 1")
	case c.MaxErrorRate < 0 || c.MaxErrorRate > 1:
		return errors.New("--max-error-rate must be between 0 and 1")
	}
	if c.ConnectTo != "" {
		if _, _, err := net.SplitHostPort(c.ConnectTo); err != nil {
			return fmt.Errorf("--connect-to: %w", err)
		}
	}
	return nil
}

// Product is one entry of the catalogue the visitors browse.
type Product struct {
	Slug      string
	VariantID string
}

// runner holds the state of one run.
type runner struct {
	cfg       Config
	transport http.RoundTripper
	catalog   []Product
	stats     *Stats
}

// Run executes the load test and returns its statistics. It returns ErrBudget (with
// the statistics) when a budget was exceeded.
func Run(ctx context.Context, cfg Config, log io.Writer) (*Stats, error) {
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	r := &runner{cfg: cfg, transport: cfg.Transport, stats: NewStats()}
	if r.transport == nil {
		r.transport = newTransport(cfg)
	}
	catalog, err := r.loadCatalog(ctx)
	if err != nil {
		return nil, err
	}
	r.catalog = catalog
	fmt.Fprintf(log, "loadtest: %d products, up to %.1f visitors/s (ramp %s, total %s)\n",
		len(catalog), cfg.Rate, cfg.Ramp, cfg.Duration)

	start := time.Now()
	r.stats.Start = start
	var wg sync.WaitGroup
	var inFlight atomic.Int64
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	due := 0.0
	last := start
loop:
	for {
		select {
		case <-ctx.Done():
			break loop
		case now := <-tick.C:
			elapsed := now.Sub(start)
			if elapsed >= cfg.Duration {
				break loop
			}
			due += cfg.rateAt(elapsed) * now.Sub(last).Seconds()
			last = now
			for ; due >= 1; due-- {
				if inFlight.Load() >= int64(cfg.MaxInFlight) {
					r.stats.drop()
					continue
				}
				inFlight.Add(1)
				wg.Go(func() {
					defer inFlight.Add(-1)
					r.visit(ctx)
				})
			}
		}
	}
	wg.Wait()
	r.stats.End = time.Now()
	if r.stats.Exceeds(cfg.P95, cfg.MaxErrorRate) {
		return r.stats, ErrBudget
	}
	return r.stats, ctx.Err()
}

// rateAt ramps linearly from 10 % to the peak rate, then holds it.
func (c Config) rateAt(elapsed time.Duration) float64 {
	if c.Ramp <= 0 || elapsed >= c.Ramp {
		return c.Rate
	}
	return c.Rate * (0.1 + 0.9*float64(elapsed)/float64(c.Ramp))
}

func newTransport(cfg Config) http.RoundTripper {
	t := httpx.Transport(cfg.ConnectTo, cfg.Insecure)
	t.MaxIdleConnsPerHost = 256
	return t
}

// visit is one customer: home page, search, a product, sometimes the cart.
func (r *runner) visit(ctx context.Context) {
	jar, _ := cookiejar.New(nil) // never fails without options
	client := &http.Client{Transport: r.transport, Jar: jar, Timeout: r.cfg.Timeout}
	locale := Locales[rand.IntN(len(Locales))] //nolint:gosec // load distribution, not security
	p := r.catalog[rand.IntN(len(r.catalog))]  //nolint:gosec // load distribution, not security

	if !r.page(ctx, client, "shop: home", r.cfg.ShopURL+"/"+locale) {
		return
	}
	if !r.gql(ctx, client, "api: search", `query($skip:Int!){search(input:{take:12,skip:$skip,groupByProduct:true}){totalItems items{slug}}}`,
		map[string]any{"skip": rand.IntN(3) * 12}, nil) { //nolint:gosec // load distribution
		return
	}
	if !r.gql(ctx, client, "api: product", `query($slug:String!){product(slug:$slug){id name variants{id priceWithTax stockLevel}}}`,
		map[string]any{"slug": p.Slug}, func(d json.RawMessage) error {
			var v struct {
				Product *struct{ ID string } `json:"product"`
			}
			if err := json.Unmarshal(d, &v); err != nil || v.Product == nil {
				return errors.New("product not found")
			}
			return nil
		}) {
		return
	}
	if rand.Float64() >= r.cfg.CartShare { //nolint:gosec // load distribution
		return
	}
	if !r.gql(ctx, client, "api: add to cart", `mutation($id:ID!){addItemToOrder(productVariantId:$id,quantity:1){__typename ... on ErrorResult{errorCode message}}}`,
		map[string]any{"id": p.VariantID}, func(d json.RawMessage) error {
			var v struct {
				Add struct {
					Typename string `json:"__typename"`
				} `json:"addItemToOrder"`
			}
			if err := json.Unmarshal(d, &v); err != nil || v.Add.Typename != "Order" {
				return errors.New("item not added")
			}
			return nil
		}) {
		return
	}
	r.gql(ctx, client, "api: cart", `{activeOrder{code totalWithTax lines{quantity}}}`, nil, func(d json.RawMessage) error {
		var v struct {
			Order *struct {
				Lines []struct{ Quantity int } `json:"lines"`
			} `json:"activeOrder"`
		}
		if err := json.Unmarshal(d, &v); err != nil || v.Order == nil || len(v.Order.Lines) == 0 {
			return errors.New("cart is empty")
		}
		return nil
	})
}

func (r *runner) page(ctx context.Context, client *http.Client, name, target string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		r.stats.record(name, 0, err)
		return false
	}
	start := time.Now()
	res, err := client.Do(req)
	if err == nil {
		_, err = io.Copy(io.Discard, res.Body)
		_ = res.Body.Close()
		if res.StatusCode >= 400 {
			err = fmt.Errorf("HTTP %d", res.StatusCode)
		}
	}
	if ctx.Err() != nil {
		return false
	}
	return r.stats.record(name, time.Since(start), err)
}

// gql posts a shop API operation; GraphQL errors, ErrorResults and answers that fail
// check (missing product, empty cart) count as errors.
func (r *runner) gql(ctx context.Context, client *http.Client, name, query string, vars map[string]any, check func(json.RawMessage) error) bool {
	start := time.Now()
	var data json.RawMessage
	err := shopAPI(ctx, client, r.cfg.APIURL, query, vars, &data)
	if err == nil && check != nil {
		err = check(data)
	}
	if ctx.Err() != nil {
		return false // stopped by the user: not a failure of the system under test
	}
	return r.stats.record(name, time.Since(start), err)
}

func shopAPI(ctx context.Context, client *http.Client, apiURL, query string, vars map[string]any, into any) error {
	body, err := json.Marshal(map[string]any{"query": query, "variables": vars})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiURL+"/shop-api", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("vendure-token", ShopChannelToken)
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if res.StatusCode >= 400 {
		return fmt.Errorf("HTTP %d", res.StatusCode)
	}
	var out struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return fmt.Errorf("invalid response: %w", err)
	}
	if len(out.Errors) > 0 {
		return fmt.Errorf("graphql: %s", out.Errors[0].Message)
	}
	if len(out.Data) == 0 || bytes.Equal(out.Data, []byte("null")) {
		return errors.New("graphql: no data")
	}
	if bytes.Contains(out.Data, []byte(`"errorCode"`)) {
		return errors.New("graphql: error result")
	}
	if into != nil {
		return json.Unmarshal(out.Data, into)
	}
	return nil
}

// loadCatalog reads the products visitors pick from (enabled, in the shop channel).
func (r *runner) loadCatalog(ctx context.Context) ([]Product, error) {
	client := &http.Client{Transport: r.transport, Timeout: 30 * time.Second}
	var data struct {
		Products struct {
			Items []struct {
				Slug     string `json:"slug"`
				Variants []struct {
					ID string `json:"id"`
				} `json:"variants"`
			} `json:"items"`
		} `json:"products"`
	}
	err := shopAPI(ctx, client, r.cfg.APIURL, `{products(options:{take:100}){items{slug variants{id}}}}`, nil, &data)
	if err != nil {
		return nil, fmt.Errorf("catalogue: %w", err)
	}
	var out []Product
	for _, p := range data.Products.Items {
		if len(p.Variants) > 0 {
			out = append(out, Product{Slug: p.Slug, VariantID: p.Variants[0].ID})
		}
	}
	if len(out) == 0 {
		return nil, errors.New("catalogue: no products in the shop channel")
	}
	slices.SortFunc(out, func(a, b Product) int { return strings.Compare(a.Slug, b.Slug) })
	return out, nil
}
