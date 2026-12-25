package cli

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/spf13/cobra"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	"github.com/benascode/zero-7/go/internal/azure"
	"github.com/benascode/zero-7/go/internal/deploy"
	"github.com/benascode/zero-7/go/internal/kube"
)

// azureDir is the working folder of azure setup: manifests, answers and the generated secrets.
const azureDir = "zero7-azure"

// azureOverlay is the overlay azure setup fills in its working folder.
var azureOverlay = filepath.Join("kubernetes", "overlays", "azure")

// The cluster add-ons of zero-7 (kubernetes/README.md), pinned by version and checksum.
var (
	envoyGateway = kube.Chart{Release: "eg", Namespace: "envoy-gateway-system", Repository: "envoyproxy/gateway-helm", // v1.10.1
		SHA256: "dfbd40989c21e3a75434e45c5bbf0ecd4cdf5a05443861eaa4f1d80782cc3148"}
	certManager = kube.Chart{Release: "cert-manager", Namespace: "cert-manager",
		URL:    "https://charts.jetstack.io/charts/cert-manager-v1.22.0.tgz",
		SHA256: "32282a777ad6a5719960dc9792877520bfa209dd5344e27f642860f28bd19301",
		Values: map[string]any{"crds": map[string]any{"enabled": true}, "config": map[string]any{
			"apiVersion": "controller.config.cert-manager.io/v1alpha1", "kind": "ControllerConfiguration",
			"gatewayAPI": map[string]any{"enabled": true}}}}
	externalSecrets = kube.Chart{Release: "external-secrets", Namespace: "external-secrets",
		URL:    "https://github.com/external-secrets/external-secrets/releases/download/helm-chart-3.0.0/external-secrets-3.0.0.tgz",
		SHA256: "94fd12937d82a2c26b809b1bf4b1d1425f89ee10d9e9ff420d45891f3cbed56a"}
)

var gvrGateway = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gateways"}

// Replaced in tests.
var (
	azureCredential = azure.Credential
	// egressAddress is the address this computer goes out with (the Kubernetes API and the Key
	// Vault accept only it).
	egressAddress = func(ctx context.Context) (string, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.ipify.org", nil)
		if err != nil {
			return "", err
		}
		resp, err := (&http.Client{Timeout: 15 * time.Second}).Do(req)
		if err != nil {
			return "", err
		}
		defer resp.Body.Close()
		b, err := io.ReadAll(io.LimitReader(resp.Body, 64))
		if err != nil {
			return "", err
		}
		ip := net.ParseIP(strings.TrimSpace(string(b)))
		if ip == nil || ip.To4() == nil {
			return "", errors.New("no IPv4 address")
		}
		return ip.String(), nil
	}
)

type azureOptions struct {
	dir, subscription, group, location, tenant string
	name, email, domain, cidr                  string
	yes, sample, sampleSet                     bool
	tag, registry, cosign, docker              string
	timeout, dnsTimeout                        time.Duration
}

func newAzureCmd(o *options, in *bufio.Reader, interactive bool, stdout, stderr io.Writer) *cobra.Command {
	ao := &azureOptions{}
	cmd := &cobra.Command{Use: "azure", Short: "Set up or remove zero-7 on Azure (AKS, PostgreSQL, Key Vault; Switzerland North)"}
	setupCmd := &cobra.Command{
		Use:   "setup",
		Short: "Everything in one step: infrastructure, cluster add-ons, signed release, base data and sample stock",
		Long: "Signs in to Azure (a code for the browser; or the service principal of " + azure.ClientIDEnv + ",\n" +
			azure.ClientSecretEnv + " and " + azure.TenantIDEnv + "). Asks for subscription, resource group (it must exist;\n" +
			"you need Owner on it), store name, e-mail and domain, shows the planned changes and creates AKS, PostgreSQL\n" +
			"and Key Vault (the infrastructure of tofu/azure), installs Envoy Gateway, cert-manager and External Secrets,\n" +
			"deploys the release of this zero7ctl and prints the DNS records. Once they resolve, it loads the base data\n" +
			"and the sample stock. Answers and secrets stay in ./" + azureDir + ": run setup again to update or to resume.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			o.tag, o.registry, o.cosign, o.docker, o.timeout = ao.tag, ao.registry, ao.cosign, ao.docker, ao.timeout
			ao.sampleSet = c.Flags().Changed("sample")
			// Without a terminal nothing is confirmed: --yes says it (infrastructure costs money).
			if !interactive && !ao.yes {
				return errors.New("not on a terminal: run with --yes")
			}
			return runAzureSetup(c.Context(), o, ao, in, interactive && !ao.yes, stdout, stderr)
		},
	}
	f := setupCmd.Flags()
	f.StringVar(&ao.dir, "dir", azureDir, "working folder with the answers, manifests and secrets")
	f.StringVar(&ao.subscription, "subscription", "", "subscription ID (default: the only one, else asked)")
	f.StringVar(&ao.group, "resource-group", "", "existing resource group (required)")
	f.StringVar(&ao.location, "location", "switzerlandnorth", "Azure region")
	f.StringVar(&ao.tenant, "tenant", "", "tenant of the browser sign-in (default: your home tenant)")
	f.StringVar(&ao.name, "name", defaultStoreName, "legal name of the store")
	f.StringVar(&ao.email, "email", "", "e-mail address of the store and of Let's Encrypt (required)")
	f.StringVar(&ao.domain, "domain", "", "domain of the hosts www., api. and kasse. (required)")
	f.StringVar(&ao.cidr, "allowed-address", "", "address (CIDR) allowed to reach the Kubernetes API and Key Vault (default: this computer's)")
	f.BoolVar(&ao.sample, "sample", true, "import the fictional sample stock")
	f.BoolVarP(&ao.yes, "yes", "y", false, "take the flags as they are, ask nothing (also applies the planned changes)")
	f.StringVar(&ao.tag, "tag", "", "image tag to deploy (default: the release of this zero7ctl)")
	f.StringVar(&ao.registry, "registry", deploy.DefaultRegistry, "image registry and path")
	f.DurationVar(&ao.timeout, "timeout", 20*time.Minute, "timeout for migrations and rollouts")
	f.DurationVar(&ao.dnsTimeout, "dns-timeout", 30*time.Minute, "how long to wait for the DNS records before the data")
	f.StringVar(&ao.cosign, "cosign", "", "cosign binary (default: from PATH, else the pinned cosign image through docker)")
	f.StringVar(&ao.docker, "docker", "docker", "docker binary (runs cosign when it is not installed)")

	var yes bool
	teardownCmd := &cobra.Command{
		Use:   "teardown",
		Short: "Delete everything azure setup created (cluster, database, Key Vault, network) and its working folder",
		Long: "Deletes the resources of the setup in the working folder (tag zero7-setup), not the resource group.\n" +
			"The Key Vault stays soft-deleted for 90 days (purge protection). Remove the DNS records yourself.",
		Args: cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			if !yes && !interactive {
				return errors.New("not on a terminal: confirm with --yes")
			}
			return runAzureTeardown(c.Context(), ao, in, !yes, stdout)
		},
	}
	teardownCmd.Flags().StringVar(&ao.dir, "dir", azureDir, "working folder of azure setup")
	teardownCmd.Flags().StringVar(&ao.tenant, "tenant", "", "tenant of the browser sign-in (default: your home tenant)")
	teardownCmd.Flags().BoolVarP(&yes, "yes", "y", false, "do not ask")

	passwordCmd := &cobra.Command{
		Use:   "password",
		Short: "Copy the password of the user superadmin of azure setup to the clipboard (never printed)",
		Args:  cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			return copySetupPassword(c.Context(), ao.dir, azureOverlay, "azure", stdout)
		},
	}
	passwordCmd.Flags().StringVar(&ao.dir, "dir", azureDir, "working folder of azure setup")

	tokenCmd := &cobra.Command{
		Use:    "token",
		Short:  "Print an AKS token as Kubernetes ExecCredential (used by the kubeconfig of azure setup)",
		Hidden: true,
		Args:   cobra.NoArgs,
		RunE: func(c *cobra.Command, _ []string) error {
			cred, err := azureCredential(ao.tenant, stderr)
			if err != nil {
				return err
			}
			tok, exp, err := azure.Token(c.Context(), cred)
			if err != nil {
				return err
			}
			return json.NewEncoder(stdout).Encode(map[string]any{
				"apiVersion": "client.authentication.k8s.io/v1", "kind": "ExecCredential",
				"status": map[string]any{"token": tok, "expirationTimestamp": exp.UTC().Format(time.RFC3339)},
			})
		},
	}
	tokenCmd.Flags().StringVar(&ao.tenant, "tenant", "", "tenant of the browser sign-in")
	cmd.AddCommand(setupCmd, newAzureRotateCmd(in, interactive, stdout), teardownCmd, passwordCmd, tokenCmd)
	return cmd
}

// copySetupPassword copies SUPERADMIN_PASSWORD of a setup working folder to the clipboard.
func copySetupPassword(ctx context.Context, dirFlag, overlay, target string, stdout io.Writer) error {
	dir, err := filepath.Abs(dirFlag)
	if err != nil {
		return err
	}
	if pw, ok := rotationSuperadminPassword(filepath.Join(dir, overlay)); ok {
		if err := copyToClipboard(ctx, []byte(pw)); err != nil {
			return fmt.Errorf("no clipboard (%w): the password is SUPERADMIN_PASSWORD in %s", err, previousSecrets)
		}
		fmt.Fprintln(stdout, "password of superadmin (still the old one, the rotation is unfinished) copied to the clipboard")
		return nil
	}
	path := filepath.Join(dir, overlay, "secrets.env")
	env, err := deploy.ReadEnv(path)
	if err != nil || env["SUPERADMIN_PASSWORD"] == "" {
		return fmt.Errorf("no password of %s setup in %s (--dir: the folder of setup)", target, dir)
	}
	if err := copyToClipboard(ctx, []byte(env["SUPERADMIN_PASSWORD"])); err != nil {
		return fmt.Errorf("no clipboard (%w): the password is SUPERADMIN_PASSWORD in %s", err, path)
	}
	fmt.Fprintln(stdout, "password of superadmin copied to the clipboard: paste it into the sign-in of the dashboard now")
	return nil
}

// azureSecretNames are the Key Vault secrets of tofu/azure; the values stay in secrets.env of
// the working folder (a second setup keeps them).
var azureSecretNames = map[string]string{ //nolint:gosec // G101: names of secrets, not credentials
	"zero7-db-admin-password": "DB_ADMIN_PASSWORD", "zero7-db-password": "DB_PASSWORD",
	"zero7-cookie-secret": "COOKIE_SECRET", "zero7-superadmin-password": "SUPERADMIN_PASSWORD",
	"zero7-nats-commerce-password": "NATS_COMMERCE_PASSWORD", "zero7-nats-inventory-password": "NATS_INVENTORY_PASSWORD",
	"zero7-nats-notification-password": "NATS_NOTIFICATION_PASSWORD", "zero7-nats-pos-password": "NATS_POS_PASSWORD",
	"zero7-inventory-db-password": "INVENTORY_DB_PASSWORD", "zero7-notification-db-password": "NOTIFICATION_DB_PASSWORD",
	"zero7-pos-db-password": "POS_DB_PASSWORD", "zero7-s3-secret-access-key": "S3_SECRET_ACCESS_KEY",
}

// alnum is a random string of letters and digits, starting with a letter (NATS reads a value
// starting with a digit as a number).
func alnum(n int) (string, error) {
	const letters = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
	const chars = letters + "0123456789"
	b := make([]byte, n)
	for i := range b {
		set := chars
		if i == 0 {
			set = letters
		}
		k, err := rand.Int(rand.Reader, big.NewInt(int64(len(set))))
		if err != nil {
			return "", err
		}
		b[i] = set[k.Int64()]
	}
	return string(b), nil
}

// newSecretsFile is a secrets.env with new random values.
func newSecretsFile() ([]byte, error) {
	var b strings.Builder
	for _, key := range sortedValues(azureSecretNames) {
		v, err := alnum(48)
		if err != nil {
			return nil, err
		}
		if key == "DB_ADMIN_PASSWORD" {
			// Azure wants three of upper case, lower case, digits and symbols.
			v = "Z7a-" + v[:40]
		}
		fmt.Fprintf(&b, "%s=%s\n", key, v)
	}
	return []byte(b.String()), nil
}

// azureSecrets writes secrets.env once and returns the values by Key Vault name.
func azureSecrets(overlay, suffix string) (map[string]string, error) {
	path := filepath.Join(overlay, "secrets.env")
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		b, err := newSecretsFile()
		if err != nil {
			return nil, err
		}
		if err := deploy.WriteEnv(path, b); err != nil {
			return nil, err
		}
	} else if err != nil {
		return nil, err
	} else if err := deploy.CheckEnvFile(path); err != nil {
		return nil, err
	}
	return secretsByName(path, suffix)
}

func sortedValues(m map[string]string) []string {
	vs := make([]string, 0, len(m))
	for _, v := range m {
		vs = append(vs, v)
	}
	slices.Sort(vs)
	return vs
}

func runAzureSetup(ctx context.Context, o *options, ao *azureOptions, in *bufio.Reader, ask bool, stdout, stderr io.Writer) error {
	if o.tag == "" {
		if Commit == "" {
			return errors.New("--tag is required (development build without a release)")
		}
		o.tag = Commit
	}
	dir, err := filepath.Abs(ao.dir)
	if err != nil {
		return err
	}
	overlay := filepath.Join(dir, azureOverlay)
	saved, _ := deploy.ReadEnv(filepath.Join(overlay, "setup.env"))
	if saved != nil {
		unlock, err := deploy.LockDir(dir)
		if err != nil {
			return err
		}
		defer unlock()
		if err := noPendingRotation(overlay); err != nil {
			return err
		}
	}
	if saved["SUFFIX"] != "" {
		// Its secrets protect the data: new ones would lock the services out of the database.
		if _, err := os.Stat(filepath.Join(overlay, "secrets.env")); err != nil {
			return fmt.Errorf("%s lacks secrets.env of the existing setup: restore it (the values are in the Key Vault), new ones would lock the data", overlay)
		}
	}
	for k, v := range map[string]*string{"SUBSCRIPTION": &ao.subscription, "RESOURCE_GROUP": &ao.group, "LOCATION": &ao.location,
		"TENANT": &ao.tenant, "STORE_LEGAL_NAME": &ao.name, "STORE_EMAIL": &ao.email, "DOMAIN": &ao.domain, "ALLOWED_ADDRESS": &ao.cidr} {
		if saved[k] != "" && (*v == "" || *v == defaultStoreName || *v == "switzerlandnorth") {
			*v = saved[k]
		}
	}
	// The sample stock as chosen the first time: a resumed setup adds none to a real store.
	if !ao.sampleSet && saved["SAMPLE"] != "" {
		ao.sample = saved["SAMPLE"] == "true"
	}
	// Only a new or an own working folder: teardown deletes the folder it marks.
	if saved == nil {
		if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
			return fmt.Errorf("%s is not empty and no working folder of azure setup: give a new folder with --dir", dir)
		}
	}

	cred, err := azureCredential(ao.tenant, stdout)
	if err != nil {
		return err
	}
	me, err := azure.WhoAmI(ctx, cred)
	if err != nil {
		return fmt.Errorf("sign-in to Azure: %w", err)
	}
	fmt.Fprintln(stdout, "Azure as", me.Name)
	if ao.subscription == "" {
		subs, err := azure.Subscriptions(ctx, cred)
		if err != nil {
			return err
		}
		switch {
		case len(subs) == 0:
			return errors.New("no subscription visible to you")
		case len(subs) == 1:
			ao.subscription = subs[0].ID
		case !ask:
			return errors.New("several subscriptions: give --subscription")
		default:
			for i, s := range subs {
				fmt.Fprintf(stdout, "  %d) %s (%s)\n", i+1, s.Name, s.ID)
			}
			answer, err := askLine(ctx, in, stdout, "Subscription (number)")
			if err != nil {
				return err
			}
			n, err := strconv.Atoi(answer)
			if err != nil || n < 1 || n > len(subs) {
				return fmt.Errorf("no subscription %q", answer)
			}
			ao.subscription = subs[n-1].ID
		}
	}
	if ao.cidr == "" {
		if ip, err := egressAddress(ctx); err == nil {
			ao.cidr = ip + "/32"
		}
	}
	if ask {
		fmt.Fprintln(stdout, "Setup in", dir, "(Enter keeps the value in brackets)")
		for _, q := range []struct {
			label string
			v     *string
		}{{"Resource group (exists, you are Owner)", &ao.group}, {"Store name", &ao.name}, {"Store e-mail", &ao.email},
			{"Domain (hosts www., api., kasse.)", &ao.domain}, {"Address allowed to reach the cluster API (CIDR)", &ao.cidr}} {
			if *q.v, err = askValue(ctx, in, stdout, q.label, *q.v); err != nil {
				return err
			}
		}
	}
	// An existing setup stays where it is (flags and answers): another place is another setup.
	for k, v := range map[string]string{"SUBSCRIPTION": ao.subscription, "RESOURCE_GROUP": ao.group} {
		if saved[k] != "" && !strings.EqualFold(saved[k], v) {
			return fmt.Errorf("%s runs in %s %s: give another --dir for a new setup", dir, strings.ToLower(strings.ReplaceAll(k, "_", " ")), saved[k])
		}
	}
	if !resourceGroupPattern.MatchString(ao.group) {
		return fmt.Errorf("resource group %q: give --resource-group", ao.group)
	}
	oo := &openshiftOptions{domain: ao.domain}
	if err := oo.hosts(); err != nil {
		return err
	}
	if !strings.Contains(ao.email, "@") || strings.ContainsAny(ao.email, " \t") {
		return fmt.Errorf("e-mail %q is not an address (--email)", ao.email)
	}
	if strings.TrimSpace(ao.name) == "" {
		return errors.New("the store name is required")
	}
	if _, n, err := net.ParseCIDR(ao.cidr); err != nil || n.IP.To4() == nil {
		return fmt.Errorf("allowed address %q is not an IPv4 CIDR like 203.0.113.10/32 (--allowed-address)", ao.cidr)
	}

	// The release first: a wrong tag or signature stops before anything costs money.
	if _, err := verifiedRelease(ctx, o, deploy.Azure, runner(stderr), stdout); err != nil {
		return err
	}
	if err := writeWorkingCopy(dir); err != nil {
		return err
	}
	if err := ensureGitignore(dir); err != nil {
		return err
	}
	suffix, setupID := saved["SUFFIX"], saved["SETUP_ID"]
	if suffix == "" {
		s, err := alnum(5)
		if err != nil {
			return err
		}
		// Lower case: the suffix is part of the Key Vault and database names.
		suffix = strings.ToLower(s)
		if setupID, err = alnum(12); err != nil {
			return err
		}
	}
	secrets, err := azureSecrets(overlay, suffix)
	if err != nil {
		return err
	}
	expires := secretsDue(saved, time.Now())
	if time.Until(expires) < 30*24*time.Hour {
		fmt.Fprintf(stdout, "-> the secrets are due for rotation on %s: zero7ctl azure rotate\n", expires.Format(time.DateOnly))
	}
	var setup strings.Builder
	for _, kv := range [][2]string{{"SUBSCRIPTION", ao.subscription}, {"RESOURCE_GROUP", ao.group}, {"LOCATION", ao.location},
		{"TENANT", ao.tenant}, {"STORE_LEGAL_NAME", strings.TrimSpace(ao.name)}, {"STORE_EMAIL", ao.email},
		{"DOMAIN", oo.domain}, {"ALLOWED_ADDRESS", ao.cidr}, {"SUFFIX", suffix}, {"SETUP_ID", setupID},
		{"SAMPLE", strconv.FormatBool(ao.sample)}, {"SECRETS_DUE", strconv.FormatInt(expires.Unix(), 10)}} {
		line, err := deploy.EnvLine(kv[0], kv[1])
		if err != nil {
			return err
		}
		setup.WriteString(line)
	}
	// Also the marker of the working folder: teardown deletes only a folder with it.
	if err := writePrivateFile(filepath.Join(overlay, "setup.env"), []byte(setup.String())); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> answers and secrets in", dir)

	params := azure.Params{Name: azureName, Suffix: suffix, Location: ao.location, SetupID: setupID, Deployer: me,
		AllowedCIDRs: []string{ao.cidr}, DBAdminPassword: secrets["zero7-db-admin-password"], Secrets: secrets,
		DiskKeyExpiration: time.Date(time.Now().Year()+3, 12, 31, 0, 0, 0, 0, time.UTC), SecretExpiration: expires}
	others, err := azure.OtherSetups(ctx, cred, ao.subscription, ao.group, setupID)
	if err != nil {
		return err
	}
	if len(others) > 0 {
		return fmt.Errorf("resource group %s holds another zero7ctl setup (%s): one setup per resource group", ao.group, strings.Join(others, ", "))
	}
	fmt.Fprintln(stdout, "-> planning the infrastructure in", ao.group)
	changes, err := azure.WhatIf(ctx, cred, ao.subscription, ao.group, params)
	if err != nil {
		return err
	}
	if len(changes) > 0 {
		for _, ch := range changes {
			fmt.Fprintf(stdout, "   %-8s %s\n", ch.Type, ch.Resource)
		}
		if !ask && !ao.yes {
			return errors.New("not on a terminal: confirm the planned changes with --yes")
		}
		if ask {
			answer, err := askLine(ctx, in, stdout, "Apply these changes (AKS, PostgreSQL and Key Vault cost money)? Type yes")
			if err != nil {
				return err
			}
			if answer != "yes" {
				return errors.New("nothing changed")
			}
		}
	} else {
		fmt.Fprintln(stdout, "   no changes")
	}
	fmt.Fprint(stdout, "-> infrastructure (AKS takes 10 to 15 minutes) ")
	out, err := azure.Deploy(ctx, cred, ao.subscription, ao.group, params, stdout)
	if err != nil {
		return err
	}
	if err := fillAzureOverlay(overlay, oo, ao, out); err != nil {
		return err
	}

	cfg, err := azure.RESTConfig(ctx, cred, ao.subscription, ao.group, out.ClusterName)
	if err != nil {
		return err
	}
	if err := writeAzureKubeconfig(cfg, ao.tenant); err != nil {
		return err
	}
	k, err := kube.New(cfg)
	if err != nil {
		return err
	}
	// Azure RBAC needs a moment for the new role of the cluster.
	if err := waitForAccess(ctx, k); err != nil {
		return err
	}
	if err := installAddons(ctx, k, dir, ao.email, out.ESOClientID, stdout); err != nil {
		return err
	}
	o.root, o.cluster = dir, k
	if err := runDeploy(ctx, o, "azure", stdout, stderr); err != nil {
		return err
	}
	addr, err := gatewayAddress(ctx, k)
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "DNS records (A) at your DNS provider:")
	for _, h := range []string{oo.shop, oo.api, oo.pos} {
		fmt.Fprintf(stdout, "   %-40s A  %s\n", h, addr)
	}
	apiURL := "https://" + oo.api
	if err := waitForHTTPS(ctx, oo.api, addr, ao.dnsTimeout, stdout); err != nil {
		fmt.Fprintln(stdout, "Once the records resolve, run zero7ctl azure setup again: it resumes and loads the data.")
		return err
	}
	if err := clusterSeed(ctx, k, apiURL, "superadmin", secrets["zero7-superadmin-password"], ao.sample, stdout); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Shop:      https://%s\nTill:      https://%s\nDashboard: https://%s/dashboard/\n", oo.shop, oo.pos, oo.api)
	fmt.Fprintln(stdout, "Sign in as superadmin: zero7ctl azure password copies the password (keep the folder", dir+": it holds the secrets)")
	return nil
}

// fillAzureOverlay puts the outputs of the infrastructure and the answers into the overlay of
// the working copy (the placeholders of kubernetes/overlays/azure).
func fillAzureOverlay(overlay string, oo *openshiftOptions, ao *azureOptions, out azure.Outputs) error {
	q := func(s string) string {
		b, _ := json.Marshal(s)
		return string(b)
	}
	for _, f := range []struct {
		name string
		repl []string
	}{
		{"kustomization.yml", []string{"AZURE-POSTGRES-FQDN", out.PostgresFQDN, "www.zero-7.ch", oo.shop,
			"api.zero-7.ch", oo.api, "kasse.zero-7.ch", oo.pos}},
		{"clustersecretstore.yml", []string{"https://AZURE-KEY-VAULT-NAME.vault.azure.net", strings.TrimSuffix(out.KeyVaultURI, "/")}},
	} {
		path := filepath.Join(overlay, f.name)
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		s := string(b)
		for i := 0; i < len(f.repl); i += 2 {
			if !strings.Contains(s, f.repl[i]) {
				return fmt.Errorf("%s lacks the placeholder %s", path, f.repl[i])
			}
			s = strings.ReplaceAll(s, f.repl[i], f.repl[i+1])
		}
		if f.name == "kustomization.yml" {
			s += fmt.Sprintf(`  # zero7ctl azure setup: store, demo mail and payment
  - target: { kind: ConfigMap, name: zero7-shop }
    patch: |-
      - { op: replace, path: /data/STORE_LEGAL_NAME, value: %s }
      - { op: replace, path: /data/STORE_EMAIL, value: %s }
  - target: { kind: ConfigMap, name: zero7-api }
    patch: |-
      - { op: replace, path: /data/EMAIL_DISABLED, value: 'true' }
      - { op: replace, path: /data/PAYMENT_DEMO, value: 'true' }
`, q(strings.TrimSpace(ao.name)), q(ao.email))
		}
		if err := os.WriteFile(path, []byte(s), 0o600); err != nil { //nolint:gosec // G703: below the working folder
			return err
		}
	}
	return nil
}

// writeAzureKubeconfig keeps the cluster access for later commands (deploy azure, seed azure):
// the token comes from zero7ctl azure token, so no kubelogin is needed.
func writeAzureKubeconfig(cfg *rest.Config, tenant string) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{"azure", "token"}
	if tenant != "" {
		args = append(args, "--tenant", tenant)
	}
	kc := clientcmdapi.NewConfig()
	kc.Clusters["zero7"] = &clientcmdapi.Cluster{Server: cfg.Host, CertificateAuthorityData: cfg.CAData}
	kc.AuthInfos["zero7"] = &clientcmdapi.AuthInfo{Exec: &clientcmdapi.ExecConfig{
		APIVersion: "client.authentication.k8s.io/v1", Command: self, Args: args, InteractiveMode: clientcmdapi.IfAvailableExecInteractiveMode}}
	kc.Contexts["zero7"] = &clientcmdapi.Context{Cluster: "zero7", AuthInfo: "zero7", Namespace: deploy.Namespace}
	kc.CurrentContext = "zero7"
	data, err := clientcmd.Write(*kc)
	if err != nil {
		return err
	}
	path := kube.ConfigFile("azure")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func waitForAccess(ctx context.Context, c cluster) error {
	deadline := time.Now().Add(5 * time.Minute)
	for {
		ok, err := c.CanI(ctx, "create", "apiextensions.k8s.io", "customresourcedefinitions", "")
		if err == nil && ok {
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("no cluster admin rights after 5 minutes: %w", err)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(waitInterval):
		}
	}
}

// installAddons installs the cluster add-ons of kubernetes/README.md (idempotent: upgrades).
func installAddons(ctx context.Context, k *kube.Client, dir, email, esoClientID string, stdout io.Writer) error {
	eso := externalSecrets
	eso.Values = map[string]any{
		"serviceAccount": map[string]any{"annotations": map[string]any{"azure.workload.identity/client-id": esoClientID}},
		"podLabels":      map[string]any{"azure.workload.identity/use": "true"},
	}
	addons := filepath.Join(dir, "kubernetes", "addons")
	for _, step := range []struct {
		chart kube.Chart
		apply string
	}{{envoyGateway, "gatewayclass.yml"}, {certManager, "clusterissuer-letsencrypt.yml"}, {eso, ""}} {
		fmt.Fprintf(stdout, "-> add-on %s\n", step.chart.Release)
		if err := k.InstallChart(ctx, step.chart, 10*time.Minute); err != nil {
			return fmt.Errorf("add-on %s: %w", step.chart.Release, err)
		}
		if step.apply == "" {
			continue
		}
		b, err := os.ReadFile(filepath.Join(addons, step.apply))
		if err != nil {
			return err
		}
		if strings.Contains(step.apply, "clusterissuer") {
			if b, err = withACMEEmail(b, email); err != nil {
				return err
			}
		}
		// The webhook of cert-manager may still start: retry for a while.
		deadline := time.Now().Add(3 * time.Minute)
		for {
			if err = k.Apply(ctx, b); err == nil || time.Now().After(deadline) {
				break
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(waitInterval):
			}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// withACMEEmail sets the contact address of the Let's Encrypt account (expiry notices).
func withACMEEmail(manifest []byte, email string) ([]byte, error) {
	objs, err := kube.Decode(manifest)
	if err != nil || len(objs) != 1 {
		return nil, fmt.Errorf("ClusterIssuer: want one object (%w)", err)
	}
	if err := unstructured.SetNestedField(objs[0].Object, email, "spec", "acme", "email"); err != nil {
		return nil, err
	}
	return json.Marshal(objs[0].Object)
}

func gatewayAddress(ctx context.Context, c cluster) (string, error) {
	deadline := time.Now().Add(10 * time.Minute)
	for {
		obj, ok, err := c.Get(ctx, gvrGateway, deploy.Namespace, "zero7")
		if err != nil {
			return "", err
		}
		if ok {
			addrs, _, _ := unstructured.NestedSlice(obj.Object, "status", "addresses")
			for _, a := range addrs {
				m, _ := a.(map[string]any)
				if v, _ := m["value"].(string); v != "" {
					return v, nil
				}
			}
		}
		if time.Now().After(deadline) {
			return "", errors.New("the Gateway zero7 got no address after 10 minutes")
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(waitInterval):
		}
	}
}

// waitForHTTPS waits until host resolves to addr and answers with a valid certificate.
func waitForHTTPS(ctx context.Context, host, addr string, timeout time.Duration, stdout io.Writer) error {
	fmt.Fprintf(stdout, "-> waiting for the DNS record of %s and its certificate (up to %s)\n", host, timeout)
	deadline := time.Now().Add(timeout)
	// No redirects: only the health answer of the api itself counts.
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	var last error
	for {
		ips, err := net.DefaultResolver.LookupHost(ctx, host)
		switch {
		case err != nil:
			last = err
		case !slices.Contains(ips, addr):
			last = fmt.Errorf("%s resolves to %s, not %s", host, strings.Join(ips, ", "), addr)
		default:
			req, rerr := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+host+"/health", nil)
			if rerr != nil {
				return rerr
			}
			resp, herr := client.Do(req)
			switch {
			case herr != nil:
				last = herr
			case resp.StatusCode/100 == 2:
				_ = resp.Body.Close()
				return nil
			default:
				_ = resp.Body.Close()
				last = fmt.Errorf("%s/health answers %s", host, resp.Status)
			}
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("%s not reachable over HTTPS: %w", host, last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * waitInterval):
		}
	}
}

// resourceGroupPattern: the characters Azure allows in resource group names.
var resourceGroupPattern = regexp.MustCompile(`^[-\w.()]{1,90}$`)

func runAzureTeardown(ctx context.Context, ao *azureOptions, in *bufio.Reader, ask bool, stdout io.Writer) error {
	dir, err := filepath.Abs(ao.dir)
	if err != nil {
		return err
	}
	saved, err := deploy.ReadEnv(filepath.Join(dir, azureOverlay, "setup.env"))
	if err != nil || saved["SETUP_ID"] == "" || saved["SUBSCRIPTION"] == "" || saved["RESOURCE_GROUP"] == "" {
		return fmt.Errorf("%s is no working folder of azure setup (--dir)", dir)
	}
	if ask {
		fmt.Fprintf(stdout, "This deletes the zero-7 cluster, database (orders, products, receipts), Key Vault and network\n"+
			"in resource group %s, and the folder %s with its secrets.\n", saved["RESOURCE_GROUP"], dir)
		answer, err := askLine(ctx, in, stdout, "Type delete to go on")
		if err != nil {
			return err
		}
		if answer != "delete" {
			return errors.New("nothing deleted")
		}
	}
	tenant := ao.tenant
	if tenant == "" {
		tenant = saved["TENANT"]
	}
	var cred azcore.TokenCredential
	if cred, err = azureCredential(tenant, stdout); err != nil {
		return err
	}
	if err := azure.Teardown(ctx, cred, saved["SUBSCRIPTION"], saved["RESOURCE_GROUP"], saved["SETUP_ID"], stdout); err != nil {
		return err
	}
	_ = os.Remove(kube.ConfigFile("azure"))
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "-> removed; the Key Vault stays soft-deleted for 90 days. Remove the DNS records of", saved["DOMAIN"], "yourself.")
	return nil
}
