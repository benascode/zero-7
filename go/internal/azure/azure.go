// Package azure provisions zero-7 on Azure without az, tofu or kubelogin: an ARM template
// (zero7.json, the same infrastructure as tofu/azure) deployed through the Azure SDK, and
// Kubernetes access to AKS with an Entra ID token of the same sign-in.
package azure

import (
	"context"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/policy"
	"github.com/Azure/azure-sdk-for-go/sdk/azcore/to"
	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
	"github.com/Azure/azure-sdk-for-go/sdk/resourcemanager/containerservice/armcontainerservice/v9"
	"github.com/Azure/azure-sdk-for-go/sdk/resourcemanager/resources/armdeployments/v2"
	"github.com/Azure/azure-sdk-for-go/sdk/resourcemanager/resources/armresources/v4"
	"github.com/Azure/azure-sdk-for-go/sdk/resourcemanager/resources/armsubscriptions/v2"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

//go:embed zero7.json
var template []byte

// DeploymentName is the name of the template deployment in the resource group.
const DeploymentName = "zero7"

// aksScope is the Entra ID application of the AKS API servers (the same for every cluster).
const aksScope = "6dae42f8-4368-4678-94ff-3960e28e3630/.default"

const armScope = "https://management.azure.com/.default"

// Environment variables of a service principal sign-in (the names of the Azure SDKs).
const (
	ClientIDEnv     = "AZURE_CLIENT_ID"
	ClientSecretEnv = "AZURE_CLIENT_SECRET" //nolint:gosec // G101: a variable name
	TenantIDEnv     = "AZURE_TENANT_ID"
)

// Credential signs in: as the service principal of AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and
// AZURE_TENANT_ID when they are set, else with a code in the browser (device code; works over
// SSH). tenant may be empty (the home tenant of the account).
func Credential(tenant string, prompt io.Writer) (azcore.TokenCredential, error) {
	if os.Getenv(ClientIDEnv) != "" && os.Getenv(ClientSecretEnv) != "" && os.Getenv(TenantIDEnv) != "" {
		return azidentity.NewClientSecretCredential(os.Getenv(TenantIDEnv), os.Getenv(ClientIDEnv), os.Getenv(ClientSecretEnv), nil)
	}
	return azidentity.NewDeviceCodeCredential(&azidentity.DeviceCodeCredentialOptions{
		TenantID: tenant,
		UserPrompt: func(_ context.Context, m azidentity.DeviceCodeMessage) error {
			fmt.Fprintf(prompt, "Sign in to Azure: open %s and enter the code %s\n", m.VerificationURL, m.UserCode)
			return nil
		},
	})
}

// Principal is who signed in.
type Principal struct {
	ObjectID, TenantID, Name string
	ServicePrincipal         bool
}

// WhoAmI reads the signed-in principal from an ARM token.
func WhoAmI(ctx context.Context, cred azcore.TokenCredential) (Principal, error) {
	tok, err := cred.GetToken(ctx, policy.TokenRequestOptions{Scopes: []string{armScope}})
	if err != nil {
		return Principal{}, err
	}
	parts := strings.Split(tok.Token, ".")
	if len(parts) != 3 {
		return Principal{}, errors.New("unexpected token format")
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Principal{}, err
	}
	var c struct {
		OID    string `json:"oid"`
		TID    string `json:"tid"`
		IDType string `json:"idtyp"`
		UPN    string `json:"upn"`
		Name   string `json:"unique_name"`
		AppID  string `json:"appid"`
	}
	if err := json.Unmarshal(payload, &c); err != nil {
		return Principal{}, err
	}
	p := Principal{ObjectID: c.OID, TenantID: c.TID, ServicePrincipal: c.IDType == "app", Name: c.UPN}
	if p.Name == "" {
		p.Name = c.Name
	}
	if p.Name == "" {
		p.Name = "app " + c.AppID
	}
	if p.ObjectID == "" {
		return Principal{}, errors.New("the token names no object id")
	}
	return p, nil
}

// Subscription is an Azure subscription the principal sees.
type Subscription struct{ ID, Name string }

// Subscriptions lists the enabled subscriptions of the principal.
func Subscriptions(ctx context.Context, cred azcore.TokenCredential) ([]Subscription, error) {
	c, err := armsubscriptions.NewClient(cred, nil)
	if err != nil {
		return nil, err
	}
	var subs []Subscription
	for p := c.NewListPager(nil); p.More(); {
		page, err := p.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, s := range page.Value {
			if s.SubscriptionID != nil && s.State != nil && *s.State == armsubscriptions.SubscriptionStateEnabled {
				subs = append(subs, Subscription{ID: *s.SubscriptionID, Name: str(s.DisplayName)})
			}
		}
	}
	return subs, nil
}

// Params are the answers for the template.
type Params struct {
	Name, Suffix, Location, SetupID string
	Deployer                        Principal
	AllowedCIDRs                    []string
	DBAdminPassword                 string
	Secrets                         map[string]string
	DiskKeyExpiration               time.Time
	// SecretExpiration is when the app secrets are due for rotation (Key Vault still serves
	// an expired secret: a date to act on, no outage).
	SecretExpiration time.Time
}

func (p Params) deployment() (*armdeployments.DeploymentProperties, error) {
	var tmpl any
	if err := json.Unmarshal(template, &tmpl); err != nil {
		return nil, err
	}
	kind := "User"
	if p.Deployer.ServicePrincipal {
		kind = "ServicePrincipal"
	}
	secrets := map[string]any{}
	for k, v := range p.Secrets {
		secrets[k] = v
	}
	param := func(v any) *armdeployments.DeploymentParameter { return &armdeployments.DeploymentParameter{Value: v} }
	return &armdeployments.DeploymentProperties{
		Mode:     to.Ptr(armdeployments.DeploymentModeIncremental),
		Template: tmpl,
		Parameters: map[string]*armdeployments.DeploymentParameter{
			"name": param(p.Name), "suffix": param(p.Suffix), "location": param(p.Location),
			"setupId": param(p.SetupID), "deployerObjectId": param(p.Deployer.ObjectID), "deployerType": param(kind),
			"apiAllowedCidrs": param(p.AllowedCIDRs), "diskKeyExpiration": param(p.DiskKeyExpiration.Unix()),
			"dbAdminPassword": param(p.DBAdminPassword), "secrets": param(secrets),
			"secretExpiration": param(p.SecretExpiration.Unix()),
		},
	}, nil
}

// Change is one predicted change of a deployment.
type Change struct{ Type, Resource string }

// WhatIf predicts the changes of the deployment (nothing is changed).
func WhatIf(ctx context.Context, cred azcore.TokenCredential, sub, rg string, p Params) ([]Change, error) {
	c, err := armdeployments.NewDeploymentsClient(sub, cred, nil)
	if err != nil {
		return nil, err
	}
	props, err := p.deployment()
	if err != nil {
		return nil, err
	}
	poller, err := c.BeginWhatIf(ctx, rg, DeploymentName, armdeployments.DeploymentWhatIf{Properties: &armdeployments.DeploymentWhatIfProperties{
		Mode: props.Mode, Template: props.Template, Parameters: props.Parameters,
	}}, nil)
	if err != nil {
		return nil, err
	}
	res, err := poller.PollUntilDone(ctx, &runtimePoll)
	if err != nil {
		return nil, err
	}
	if res.Error != nil {
		return nil, fmt.Errorf("what-if: %s", errorText(res.Error))
	}
	var changes []Change
	if res.Properties != nil {
		for _, ch := range res.Properties.Changes {
			t := string(*ch.ChangeType)
			if t == string(armdeployments.ChangeTypeNoChange) || t == string(armdeployments.ChangeTypeIgnore) {
				continue
			}
			changes = append(changes, Change{Type: t, Resource: shortID(str(ch.ResourceID))})
		}
	}
	sort.Slice(changes, func(i, j int) bool { return changes[i].Resource < changes[j].Resource })
	return changes, nil
}

// Outputs are the values of a finished deployment for the overlay.
type Outputs struct{ ClusterName, PostgresFQDN, KeyVaultURI, ESOClientID string }

// Deploy runs the template and waits (AKS takes 10 to 15 minutes); progress gets a dot a minute.
func Deploy(ctx context.Context, cred azcore.TokenCredential, sub, rg string, p Params, progress io.Writer) (Outputs, error) {
	c, err := armdeployments.NewDeploymentsClient(sub, cred, nil)
	if err != nil {
		return Outputs{}, err
	}
	props, err := p.deployment()
	if err != nil {
		return Outputs{}, err
	}
	poller, err := c.BeginCreateOrUpdate(ctx, rg, DeploymentName, armdeployments.Deployment{Properties: props,
		Tags: map[string]*string{"zero7-setup": to.Ptr(p.SetupID)}}, nil)
	if err != nil {
		return Outputs{}, err
	}
	tick := time.NewTicker(time.Minute)
	defer tick.Stop()
	for !poller.Done() {
		if _, err := poller.Poll(ctx); err != nil {
			return Outputs{}, deploymentError(ctx, cred, sub, rg, err)
		}
		select {
		case <-ctx.Done():
			return Outputs{}, ctx.Err()
		case <-tick.C:
			fmt.Fprint(progress, ".")
		case <-time.After(runtimePoll.Frequency):
		}
	}
	res, err := poller.Result(ctx)
	fmt.Fprintln(progress)
	if err != nil {
		return Outputs{}, deploymentError(ctx, cred, sub, rg, err)
	}
	out := Outputs{}
	if res.Properties != nil {
		m, _ := res.Properties.Outputs.(map[string]any)
		get := func(k string) string {
			v, _ := m[k].(map[string]any)
			s, _ := v["value"].(string)
			return s
		}
		out = Outputs{ClusterName: get("clusterName"), PostgresFQDN: get("postgresFqdn"),
			KeyVaultURI: get("keyVaultUri"), ESOClientID: get("esoClientId")}
	}
	if out.ClusterName == "" || out.PostgresFQDN == "" || out.KeyVaultURI == "" || out.ESOClientID == "" {
		return out, errors.New("the deployment returned incomplete outputs")
	}
	return out, nil
}

// deploymentError adds the failed operations of the deployment to err (the poller's error
// names only the deployment).
func deploymentError(ctx context.Context, cred azcore.TokenCredential, sub, rg string, err error) error {
	ops, oerr := armdeployments.NewDeploymentOperationsClient(sub, cred, nil)
	if oerr != nil {
		return err
	}
	var msgs []string
	for p := ops.NewListPager(rg, DeploymentName, nil); p.More(); {
		page, perr := p.NextPage(ctx)
		if perr != nil {
			break
		}
		for _, op := range page.Value {
			if op.Properties == nil || str(op.Properties.ProvisioningState) != "Failed" {
				continue
			}
			target := ""
			if op.Properties.TargetResource != nil {
				target = shortID(str(op.Properties.TargetResource.ID))
			}
			status, _ := json.Marshal(op.Properties.StatusMessage)
			msgs = append(msgs, fmt.Sprintf("%s: %s", target, status))
		}
	}
	if len(msgs) == 0 {
		return err
	}
	return fmt.Errorf("%w\n%s", err, strings.Join(msgs, "\n"))
}

// RESTConfig is the Kubernetes access to an AKS cluster with Entra ID tokens of cred (no
// kubelogin): address and CA come from the cluster's user kubeconfig.
func RESTConfig(ctx context.Context, cred azcore.TokenCredential, sub, rg, cluster string) (*rest.Config, error) {
	c, err := armcontainerservice.NewManagedClustersClient(sub, cred, nil)
	if err != nil {
		return nil, err
	}
	res, err := c.ListClusterUserCredentials(ctx, rg, cluster, &armcontainerservice.ManagedClustersClientListClusterUserCredentialsOptions{
		Format: to.Ptr(armcontainerservice.FormatExec)})
	if err != nil {
		return nil, err
	}
	if len(res.Kubeconfigs) == 0 {
		return nil, errors.New("AKS returned no kubeconfig")
	}
	kc, err := clientcmd.Load(res.Kubeconfigs[0].Value)
	if err != nil {
		return nil, err
	}
	ctxName := kc.CurrentContext
	kctx, ok := kc.Contexts[ctxName]
	if !ok {
		return nil, errors.New("AKS kubeconfig without a current context")
	}
	cl, ok := kc.Clusters[kctx.Cluster]
	if !ok {
		return nil, errors.New("AKS kubeconfig without its cluster")
	}
	cfg := &rest.Config{Host: cl.Server, TLSClientConfig: rest.TLSClientConfig{CAData: cl.CertificateAuthorityData}}
	cfg.Wrap(func(rt http.RoundTripper) http.RoundTripper { return &bearer{cred: cred, next: rt} })
	return cfg, nil
}

// Token is an Entra ID token for the AKS API (ExecCredential of the kubeconfig zero7ctl writes).
func Token(ctx context.Context, cred azcore.TokenCredential) (string, time.Time, error) {
	t, err := cred.GetToken(ctx, policy.TokenRequestOptions{Scopes: []string{aksScope}})
	return t.Token, t.ExpiresOn, err
}

// bearer adds a fresh token to every request (the credential caches and renews it).
type bearer struct {
	cred azcore.TokenCredential
	next http.RoundTripper
}

func (b *bearer) RoundTrip(req *http.Request) (*http.Response, error) {
	t, err := b.cred.GetToken(req.Context(), policy.TokenRequestOptions{Scopes: []string{aksScope}})
	if err != nil {
		return nil, err
	}
	r := req.Clone(req.Context())
	r.Header.Set("Authorization", "Bearer "+t.Token)
	return b.next.RoundTrip(r)
}

// deleteOrder removes the resources so that nothing in use goes first: the cluster (it uses
// the disk encryption set and the subnet), the database, then what they depended on.
var deleteOrder = []string{
	"microsoft.containerservice/managedclusters",
	"microsoft.dbforpostgresql/flexibleservers",
	"microsoft.compute/diskencryptionsets",
	"microsoft.managedidentity/userassignedidentities",
	"microsoft.keyvault/vaults",
	"microsoft.network/privatednszones/virtualnetworklinks",
	"microsoft.network/privatednszones",
	"microsoft.network/virtualnetworks",
}

// Teardown deletes the resources of one setup (tag zero7-setup) and the deployment record. A
// Key Vault stays soft-deleted for 90 days (purge protection).
func Teardown(ctx context.Context, cred azcore.TokenCredential, sub, rg, setupID string, log io.Writer) error {
	rc, err := armresources.NewClient(sub, cred, nil)
	if err != nil {
		return err
	}
	pc, err := armresources.NewProvidersClient(sub, cred, nil)
	if err != nil {
		return err
	}
	var ids []string
	filter := fmt.Sprintf("tagName eq 'zero7-setup' and tagValue eq '%s'", strings.ReplaceAll(setupID, "'", ""))
	for p := rc.NewListByResourceGroupPager(rg, &armresources.ClientListByResourceGroupOptions{Filter: &filter}); p.More(); {
		page, err := p.NextPage(ctx)
		if err != nil {
			return err
		}
		for _, r := range page.Value {
			ids = append(ids, str(r.ID))
		}
	}
	typeOf := func(id string) string {
		parts := strings.Split(strings.ToLower(id), "/providers/")
		segs := strings.Split(parts[len(parts)-1], "/")
		t := segs[0]
		for i := 1; i < len(segs); i += 2 {
			t += "/" + segs[i]
		}
		return t
	}
	rank := func(id string) int {
		if i := slices.Index(deleteOrder, typeOf(id)); i >= 0 {
			return i
		}
		return len(deleteOrder)
	}
	// Only the types the template creates: a foreign resource with the tag stays.
	ids = slices.DeleteFunc(ids, func(id string) bool {
		if rank(id) < len(deleteOrder) {
			return false
		}
		fmt.Fprintln(log, "-> kept (not created by setup):", shortID(id))
		return true
	})
	sort.SliceStable(ids, func(i, j int) bool { return rank(ids[i]) < rank(ids[j]) })
	versions := map[string]string{}
	for _, id := range ids {
		version, err := apiVersion(ctx, pc, typeOf(id), versions)
		if err != nil {
			return err
		}
		fmt.Fprintln(log, "-> deleting", shortID(id))
		poller, err := rc.BeginDeleteByID(ctx, id, version, nil)
		if err != nil {
			return fmt.Errorf("delete %s: %w", shortID(id), err)
		}
		if _, err := poller.PollUntilDone(ctx, &runtimePoll); err != nil {
			return fmt.Errorf("delete %s: %w", shortID(id), err)
		}
	}
	dc, err := armdeployments.NewDeploymentsClient(sub, cred, nil)
	if err != nil {
		return err
	}
	// The deployment record, if it is the one of this setup.
	d, err := dc.Get(ctx, rg, DeploymentName, nil)
	if err != nil {
		var re *azcore.ResponseError
		if errors.As(err, &re) && re.StatusCode == http.StatusNotFound {
			return nil
		}
		return err
	}
	if deploymentSetupID(d.Properties) != setupID {
		return nil
	}
	poller, err := dc.BeginDelete(ctx, rg, DeploymentName, nil)
	if err != nil {
		return fmt.Errorf("delete the deployment record: %w", err)
	}
	_, err = poller.PollUntilDone(ctx, &runtimePoll)
	return err
}

// deploymentSetupID is the parameter setupId of a deployment ("" when there is none).
func deploymentSetupID(p *armdeployments.DeploymentPropertiesExtended) string {
	if p == nil {
		return ""
	}
	params, _ := p.Parameters.(map[string]any)
	v, _ := params["setupId"].(map[string]any)
	id, _ := v["value"].(string)
	return id
}

// OtherSetups lists the setup IDs of other zero7ctl setups in a resource group: their
// resources share fixed names with this one, so a second setup would take them over.
func OtherSetups(ctx context.Context, cred azcore.TokenCredential, sub, rg, setupID string) ([]string, error) {
	rc, err := armresources.NewClient(sub, cred, nil)
	if err != nil {
		return nil, err
	}
	filter := "tagName eq 'zero7-setup'"
	var others []string
	for p := rc.NewListByResourceGroupPager(rg, &armresources.ClientListByResourceGroupOptions{Filter: &filter}); p.More(); {
		page, err := p.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, r := range page.Value {
			if v := r.Tags["zero7-setup"]; v != nil && *v != setupID && !slices.Contains(others, *v) {
				others = append(others, *v)
			}
		}
	}
	return others, nil
}

// apiVersion is the newest non-preview API version of a resource type.
func apiVersion(ctx context.Context, pc *armresources.ProvidersClient, typ string, cache map[string]string) (string, error) {
	if v, ok := cache[typ]; ok {
		return v, nil
	}
	ns, rest, _ := strings.Cut(typ, "/")
	p, err := pc.Get(ctx, ns, nil)
	if err != nil {
		return "", err
	}
	for _, rt := range p.ResourceTypes {
		if !strings.EqualFold(str(rt.ResourceType), rest) {
			continue
		}
		for _, v := range rt.APIVersions {
			if !strings.Contains(strings.ToLower(*v), "preview") {
				cache[typ] = *v
				return *v, nil
			}
		}
	}
	return "", fmt.Errorf("no API version for %s", typ)
}

// shortID is the part of a resource id after the resource group.
func shortID(id string) string {
	if _, after, ok := strings.Cut(id, "/providers/"); ok {
		return after
	}
	return id
}

func errorText(e *armdeployments.ErrorResponse) string {
	b, _ := json.Marshal(e)
	return string(b)
}

// Resource Manager API versions of the resources RotateSecrets changes (as in zero7.json).
const (
	vaultSecretAPI = "2024-11-01"
	postgresAPI    = "2025-08-01"
)

// RotateSecrets writes new values of the app secrets, due at expires, into the Key Vault of a
// setup and gives its database server the new administrator password. Both go through Azure
// Resource Manager, like setup: no data-plane role and no network rule of the vault is needed,
// and nothing else of the infrastructure changes. Repeating it with the same values is harmless.
func RotateSecrets(ctx context.Context, cred azcore.TokenCredential, sub, rg, name, suffix string,
	secrets map[string]string, dbAdminPassword string, expires time.Time, log io.Writer) error {
	rc, err := armresources.NewClient(sub, cred, nil)
	if err != nil {
		return err
	}
	base := fmt.Sprintf("/subscriptions/%s/resourceGroups/%s/providers", sub, rg)
	vault := fmt.Sprintf("%s/Microsoft.KeyVault/vaults/kv-%s-%s", base, name, suffix)
	for _, key := range slices.Sorted(maps.Keys(secrets)) {
		p, err := rc.BeginCreateOrUpdateByID(ctx, vault+"/secrets/"+key, vaultSecretAPI, armresources.GenericResource{
			Properties: map[string]any{"value": secrets[key], "contentType": "text/plain",
				"attributes": map[string]any{"enabled": true, "exp": expires.Unix()}}}, nil)
		if err != nil {
			return fmt.Errorf("key vault secret %s: %w", key, err)
		}
		if _, err := p.PollUntilDone(ctx, nil); err != nil {
			return fmt.Errorf("key vault secret %s: %w", key, err)
		}
	}
	fmt.Fprintf(log, "-> %d secrets in the Key Vault (due %s)\n", len(secrets), expires.Format(time.DateOnly))
	server := fmt.Sprintf("%s/Microsoft.DBforPostgreSQL/flexibleServers/psql-%s-%s", base, name, suffix)
	p, err := rc.BeginUpdateByID(ctx, server, postgresAPI, armresources.GenericResource{
		Properties: map[string]any{"administratorLoginPassword": dbAdminPassword}}, nil)
	if err != nil {
		return fmt.Errorf("database administrator password: %w", err)
	}
	if _, err := p.PollUntilDone(ctx, nil); err != nil {
		return fmt.Errorf("database administrator password: %w", err)
	}
	fmt.Fprintln(log, "-> new administrator password of the database server")
	return nil
}

// SetAllowedAddresses replaces the networks allowed to reach the API server of a cluster.
func SetAllowedAddresses(ctx context.Context, cred azcore.TokenCredential, sub, rg, cluster string, cidrs []string) error {
	mc, err := armcontainerservice.NewManagedClustersClient(sub, cred, nil)
	if err != nil {
		return err
	}
	got, err := mc.Get(ctx, rg, cluster, nil)
	if err != nil {
		return err
	}
	c := got.ManagedCluster
	if c.Properties == nil {
		return fmt.Errorf("cluster %s has no properties", cluster)
	}
	if c.Properties.APIServerAccessProfile == nil {
		c.Properties.APIServerAccessProfile = &armcontainerservice.ManagedClusterAPIServerAccessProfile{}
	}
	c.Properties.APIServerAccessProfile.AuthorizedIPRanges = to.SliceOfPtrs(cidrs...)
	p, err := mc.BeginCreateOrUpdate(ctx, rg, cluster, c, nil)
	if err != nil {
		return err
	}
	_, err = p.PollUntilDone(ctx, nil)
	return err
}
