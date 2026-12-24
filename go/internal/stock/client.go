package stock

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Client talks to the Admin API of the commerce core and to the inventory service, both
// behind the API host (/admin-api, /inventory) and with the same staff session.
type Client struct {
	APIURL string // e.g. https://api.example.ch
	HTTP   *http.Client
	// Interval is the minimum time between two requests (0: no limit). The gateways limit
	// the requests per client address (Envoy Gateway, Caddy, the OpenShift router); the
	// router closes the connection without an answer, so requests are paced, not retried.
	Interval time.Duration
	token    string
	mu       sync.Mutex
	next     time.Time
}

// pace waits until the next request may go out.
func (c *Client) pace(ctx context.Context) error {
	if c.Interval <= 0 {
		return nil
	}
	c.mu.Lock()
	now := time.Now()
	at := c.next
	if at.Before(now) {
		at = now
	}
	c.next = at.Add(c.Interval)
	c.mu.Unlock()
	t := time.NewTimer(time.Until(at))
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// CheckURL accepts https://host without user info, path, query or fragment; plain http
// only for a local stack (localhost, *.localhost, loopback addresses): the staff password
// is sent with the login.
func CheckURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil ||
		strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("--api-url: want https://host, got %q", raw)
	}
	if u.Scheme == "http" && !isLocal(u.Hostname()) {
		return fmt.Errorf("--api-url: plain http only for local stacks, got %q", raw)
	}
	return nil
}

func isLocal(host string) bool {
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// NoRedirects keeps requests (and the login body) at the given origin.
func NoRedirects(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

const maxResponse = 16 << 20

// Login signs in a staff user; the session token is sent with every later request.
func (c *Client) Login(ctx context.Context, user, password string) error {
	var out struct {
		Login struct {
			Typename string `json:"__typename"`
			Message  string `json:"message"`
		} `json:"login"`
	}
	header, err := c.do(ctx, "", `mutation($u:String!,$p:String!){login(username:$u,password:$p){__typename ... on ErrorResult{message}}}`,
		map[string]any{"u": user, "p": password}, &out)
	if err != nil {
		return fmt.Errorf("login: %w", err)
	}
	if out.Login.Typename != "CurrentUser" {
		return fmt.Errorf("login as %s failed: %s", user, out.Login.Message)
	}
	c.token = header.Get("vendure-auth-token")
	if c.token == "" {
		return errors.New("login: no session token in the answer (bearer tokens disabled?)")
	}
	return nil
}

// Logout ends the session; errors are ignored (the session expires anyway).
func (c *Client) Logout(ctx context.Context) {
	if c.token != "" {
		_, _ = c.do(ctx, "", `mutation{logout{success}}`, nil, nil)
		c.token = ""
	}
}

// GQL runs an Admin API operation in the default channel and decodes its data into into.
func (c *Client) GQL(ctx context.Context, query string, vars map[string]any, into any) error {
	_, err := c.do(ctx, "", query, vars, into)
	return err
}

// GQLChannel runs an admin API operation in the channel with the given token (prices are per channel).
func (c *Client) GQLChannel(ctx context.Context, channelToken, query string, vars map[string]any, into any) error {
	_, err := c.do(ctx, channelToken, query, vars, into)
	return err
}

func (c *Client) do(ctx context.Context, channelToken, query string, vars map[string]any, into any) (http.Header, error) {
	raw, header, err := c.post(ctx, "/admin-api", channelToken, map[string]any{"query": query, "variables": vars})
	if err != nil {
		return nil, err
	}
	var out struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("admin api: invalid answer: %w", err)
	}
	if len(out.Errors) > 0 {
		return nil, fmt.Errorf("admin api: %s", out.Errors[0].Message)
	}
	if len(out.Data) == 0 || bytes.Equal(out.Data, []byte("null")) {
		return nil, errors.New("admin api: no data")
	}
	if into != nil {
		if err := json.Unmarshal(out.Data, into); err != nil {
			return nil, fmt.Errorf("admin api: %w", err)
		}
	}
	return header, nil
}

// Inventory posts a JSON body to the inventory service (path below /inventory).
func (c *Client) Inventory(ctx context.Context, path string, body, into any) error {
	raw, _, err := c.post(ctx, "/inventory"+path, "", body)
	if err != nil {
		return fmt.Errorf("inventory: %w", err)
	}
	if into != nil {
		if err := json.Unmarshal(raw, into); err != nil {
			return fmt.Errorf("inventory: invalid answer: %w", err)
		}
	}
	return nil
}

func (c *Client) post(ctx context.Context, path, channelToken string, body any) ([]byte, http.Header, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(c.APIURL, "/")+path, bytes.NewReader(payload))
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if err := c.pace(ctx); err != nil {
		return nil, nil, err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	if channelToken != "" {
		req.Header.Set("vendure-token", channelToken)
	}
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxResponse))
	if err != nil {
		return nil, nil, err
	}
	if res.StatusCode >= 300 {
		return nil, nil, fmt.Errorf("HTTP %d: %s", res.StatusCode, errorMessage(raw))
	}
	return raw, res.Header, nil
}

// errorMessage picks the message of a NestJS error answer, else a short prefix of the body.
func errorMessage(raw []byte) string {
	var e struct {
		Message any `json:"message"`
	}
	if json.Unmarshal(raw, &e) == nil && e.Message != nil {
		return fmt.Sprint(e.Message)
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 200 {
		s = s[:200] + "..."
	}
	return s
}
