package stock

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// staffAPI answers the staff queries for anna@example.ch (id 7) and records the mutations.
func staffAPI(t *testing.T, result string) (*Client, *[]string) {
	t.Helper()
	var mutations []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Query     string         `json:"query"`
			Variables map[string]any `json:"variables"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		reply := func(v any) { _ = json.NewEncoder(w).Encode(map[string]any{"data": v}) }
		switch {
		case strings.Contains(req.Query, "administrators("):
			var items []any
			if req.Variables["e"] == "anna@example.ch" {
				items = append(items, map[string]any{"id": "7", "emailAddress": "anna@example.ch"})
			}
			reply(map[string]any{"administrators": map[string]any{"items": items}})
		case strings.Contains(req.Query, "updateAdministrator"):
			in := req.Variables["i"].(map[string]any)
			mutations = append(mutations, "update "+in["id"].(string))
			reply(map[string]any{"updateAdministrator": map[string]any{"id": "7"}})
		case strings.Contains(req.Query, "deleteAdministrator"):
			mutations = append(mutations, "delete "+req.Variables["id"].(string))
			reply(map[string]any{"deleteAdministrator": map[string]any{"result": result, "message": "in use"}})
		default:
			http.Error(w, "unexpected query", http.StatusBadRequest)
		}
	}))
	t.Cleanup(srv.Close)
	return &Client{APIURL: srv.URL, HTTP: srv.Client()}, &mutations
}

func TestStaffPasswordAndRemove(t *testing.T) {
	ctx := context.Background()
	c, mutations := staffAPI(t, "DELETED")
	if err := SetStaffPassword(ctx, c, "anna@example.ch", strings.Repeat("x", 16)); err != nil {
		t.Fatal(err)
	}
	if err := RemoveStaff(ctx, c, "anna@example.ch"); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(*mutations, ","); got != "update 7,delete 7" {
		t.Errorf("mutations %s", got)
	}
	for name, err := range map[string]error{
		"unknown user":    SetStaffPassword(ctx, c, "bob@example.ch", strings.Repeat("x", 16)),
		"short password":  SetStaffPassword(ctx, c, "anna@example.ch", "short"),
		"superadmin pw":   SetStaffPassword(ctx, c, "superadmin", strings.Repeat("x", 16)),
		"superadmin gone": RemoveStaff(ctx, c, "superadmin"),
	} {
		if err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	c, _ = staffAPI(t, "NOT_DELETED")
	if err := RemoveStaff(ctx, c, "anna@example.ch"); err == nil || !strings.Contains(err.Error(), "in use") {
		t.Errorf("refused deletion: %v", err)
	}
}
