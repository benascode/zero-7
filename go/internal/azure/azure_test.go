package azure

import (
	"encoding/json"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// Every parameter the template declares is given, and no other.
func TestDeploymentMatchesTheTemplate(t *testing.T) {
	var tmpl struct {
		Parameters map[string]struct {
			DefaultValue any `json:"defaultValue"`
		} `json:"parameters"`
		Resources []struct {
			Type       string `json:"type"`
			APIVersion string `json:"apiVersion"`
		} `json:"resources"`
	}
	if err := json.Unmarshal(template, &tmpl); err != nil {
		t.Fatal(err)
	}
	props, err := Params{Name: "z7-demo", Suffix: "abcde", SetupID: "id", Deployer: Principal{ObjectID: "o"},
		AllowedCIDRs: []string{"198.51.100.1/32"}, Secrets: map[string]string{"a": "b"}, DiskKeyExpiration: time.Now()}.deployment()
	if err != nil {
		t.Fatal(err)
	}
	for name := range props.Parameters {
		if _, ok := tmpl.Parameters[name]; !ok {
			t.Errorf("parameter %s not in the template", name)
		}
	}
	for name, p := range tmpl.Parameters {
		if _, ok := props.Parameters[name]; !ok && p.DefaultValue == nil {
			t.Errorf("required parameter %s not given", name)
		}
	}
	if props.Parameters["deployerType"].Value != "User" {
		t.Error("a user signed in, deployerType must be User")
	}
	var types []string
	for _, r := range tmpl.Resources {
		types = append(types, r.Type)
		if strings.Contains(r.APIVersion, "preview") {
			t.Errorf("%s uses a preview API", r.Type)
		}
	}
	// Teardown deletes these in order; every tagged type of the template must be among them
	// (role assignments go with the resource they are scoped to).
	for _, typ := range types {
		if strings.Count(typ, "/") == 1 && typ != "Microsoft.Authorization/roleAssignments" &&
			!slices.Contains(deleteOrder, strings.ToLower(typ)) {
			t.Errorf("teardown does not know %s", typ)
		}
	}
}

func TestShortID(t *testing.T) {
	id := "/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv"
	if got := shortID(id); got != "Microsoft.KeyVault/vaults/kv" {
		t.Errorf("shortID = %q", got)
	}
}

// Every variables('x') and variables('role').y of the template is defined (ARM finds a typo
// only at deploy time).
func TestTemplateReferencesDefinedVariables(t *testing.T) {
	var tpl struct {
		Variables map[string]json.RawMessage `json:"variables"`
	}
	if err := json.Unmarshal(template, &tpl); err != nil {
		t.Fatal(err)
	}
	defined := map[string]bool{}
	for k := range tpl.Variables {
		defined[k] = true
	}
	// Variables of copy loops ("copy": [{"name": ...}]).
	var copies []struct {
		Name string `json:"name"`
	}
	if raw, ok := tpl.Variables["copy"]; ok {
		if err := json.Unmarshal(raw, &copies); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range copies {
		defined[c.Name] = true
	}
	var roles map[string]string
	if err := json.Unmarshal(tpl.Variables["role"], &roles); err != nil {
		t.Fatal(err)
	}
	s := string(template)
	for _, m := range regexp.MustCompile(`variables\('(\w+)'\)(?:\.(\w+))?`).FindAllStringSubmatch(s, -1) {
		if !defined[m[1]] {
			t.Errorf("variable %s is not defined", m[1])
		}
		if m[1] == "role" && roles[m[2]] == "" {
			t.Errorf("role %s is not defined", m[2])
		}
	}
}
