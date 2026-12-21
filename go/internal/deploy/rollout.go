package deploy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/benascode/zero-7/go/internal/pki"
	"go.yaml.in/yaml/v3"
)

// MigrationSelector selects the migration jobs (one per service owning a database).
const MigrationSelector = "app.kubernetes.io/component=migration"

// DBSetupSelector selects the job that creates the database and login of every service.
const DBSetupSelector = "app.kubernetes.io/component=db-setup"

// JobSelector selects every job zero7ctl recreates on each rollout.
const JobSelector = "app.kubernetes.io/component in (migration,db-setup)"

// PartOfSelector selects every workload of zero-7.
const PartOfSelector = "app.kubernetes.io/part-of=zero7"

// Phases splits rendered manifests into the rollout order: namespaces; the platform
// (config, secrets, services, databases, the db-setup job); the migration jobs, which
// need the service databases; and the app workloads (Deployments). Apps roll out only
// after the migrations succeeded, so no pod runs against an old schema.
type Phases struct {
	Namespaces []byte
	Platform   []byte
	Migrations []byte
	Apps       []byte
}

// Split sorts the documents of a multi-document YAML stream into phases.
func Split(manifests []byte) (Phases, error) {
	var p Phases
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return Phases{}, fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) == 0 {
			continue
		}
		var meta struct {
			Kind     string `yaml:"kind"`
			Metadata struct {
				Labels map[string]string `yaml:"labels"`
			} `yaml:"metadata"`
		}
		if err := doc.Decode(&meta); err != nil {
			return Phases{}, fmt.Errorf("parse manifest: %w", err)
		}
		if meta.Kind == "" {
			return Phases{}, errors.New("manifest without kind")
		}
		out, err := yaml.Marshal(&doc)
		if err != nil {
			return Phases{}, err
		}
		dst := &p.Platform
		switch meta.Kind {
		case "Namespace":
			dst = &p.Namespaces
		case "Deployment":
			dst = &p.Apps
		case "Job":
			if meta.Metadata.Labels["app.kubernetes.io/component"] == "migration" {
				dst = &p.Migrations
			}
		}
		*dst = append(*dst, "---\n"...)
		*dst = append(*dst, out...)
	}
	if len(p.Namespaces) == 0 || len(p.Apps) == 0 {
		return Phases{}, errors.New("manifests contain no Namespace or no Deployment")
	}
	return p, nil
}

// Kubernetes rolls out rendered manifests with kubectl (or oc).
type Kubernetes struct {
	Run              Runner
	Kubectl          string
	Context          string // kubeconfig context; empty = current
	MigrationTimeout time.Duration
	RolloutTimeout   time.Duration
	Log              io.Writer
}

func (k Kubernetes) kubectl(ctx context.Context, stdin []byte, args ...string) error {
	if k.Context != "" {
		args = append([]string{"--context", k.Context}, args...)
	}
	c := Cmd{Name: k.Kubectl, Args: args, Stdin: stdin}
	fmt.Fprintf(k.Log, "-> %s\n", c)
	out, err := k.Run.Run(ctx, c)
	if len(out) > 0 {
		_, _ = k.Log.Write(out)
	}
	return err
}

// NATSTLSSecret holds the private CA and the server certificate of the event bus.
const NATSTLSSecret = "zero7-nats-tls" //nolint:gosec // G101: the name of a Secret, not a credential

// natsHosts are the names clients use for the NATS service inside the cluster.
var natsHosts = []string{"zero7-nats", "zero7-nats.zero7.svc", "zero7-nats.zero7.svc.cluster.local"}

// DBTLSSecret holds the private CA and the server certificate of the database of the
// postgres-statefulset component (StatefulSet DBStatefulSet).
const DBTLSSecret = "zero7-db-tls" //nolint:gosec // G101: the name of a Secret, not a credential

// DBStatefulSet is the database of the postgres-statefulset component.
const DBStatefulSet = "zero7-db"

// dbHosts are the names clients use for the database service inside the cluster.
var dbHosts = []string{"zero7-db", "zero7-db.zero7.svc", "zero7-db.zero7.svc.cluster.local"}

// ensureTLS creates a TLS secret (private CA and server certificate for hosts), or renews
// it when it is invalid or expires within 30 days. It returns the digest of certificate
// and CA (NATSTLSAnnotation, DBTLSAnnotation). The secret is read without logging: it
// holds the private key.
func (k Kubernetes) ensureTLS(ctx context.Context, name string, hosts []string, now time.Time) (string, error) {
	args := []string{"-n", Namespace, "get", "secret", name, "-o", "json", "--ignore-not-found"}
	if k.Context != "" {
		args = append([]string{"--context", k.Context}, args...)
	}
	out, err := k.Run.Run(ctx, Cmd{Name: k.Kubectl, Args: args})
	if err != nil {
		return "", err
	}
	dir, err := os.MkdirTemp("", "zero7-tls-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	existed := len(bytes.TrimSpace(out)) > 0
	if existed {
		var secret struct {
			Data map[string][]byte `json:"data"`
		}
		if err := json.Unmarshal(out, &secret); err != nil {
			return "", fmt.Errorf("secret %s: %w", name, err)
		}
		for key, file := range map[string]string{"ca.crt": pki.CAFile, "tls.crt": pki.CertFile, "tls.key": pki.KeyFile} {
			if b, ok := secret.Data[key]; ok {
				if err := os.WriteFile(filepath.Join(dir, file), b, 0o600); err != nil {
					return "", err
				}
			}
		}
	}
	created, err := pki.EnsureServerTLS(dir, hosts, now)
	if err != nil {
		return "", err
	}
	data := map[string][]byte{}
	digest := sha256.New()
	for _, key := range []string{"ca.crt", "tls.crt", "tls.key"} {
		file := map[string]string{"ca.crt": pki.CAFile, "tls.crt": pki.CertFile, "tls.key": pki.KeyFile}[key]
		b, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			return "", err
		}
		data[key] = b
		if key != "tls.key" {
			digest.Write(b)
		}
	}
	sum := hex.EncodeToString(digest.Sum(nil))[:16]
	if !created {
		return sum, nil
	}
	manifest, err := json.Marshal(map[string]any{
		"apiVersion": "v1",
		"kind":       "Secret",
		"type":       "Opaque",
		"metadata": map[string]any{
			"name":      name,
			"namespace": Namespace,
			"labels":    map[string]string{"app.kubernetes.io/part-of": "zero7"},
		},
		"data": data,
	})
	if err != nil {
		return "", err
	}
	fmt.Fprintf(k.Log, "-> new TLS certificate (secret %s)\n", name)
	if err := k.kubectl(ctx, manifest, "apply", "--server-side", "--force-conflicts", "--field-manager", "zero7ctl", "-f", "-"); err != nil {
		return "", err
	}
	return sum, nil
}

// Apply runs the phases in order and waits for migrations and rollouts.
func (k Kubernetes) Apply(ctx context.Context, p Phases) error {
	apply := []string{"apply", "--server-side", "--force-conflicts", "--field-manager", "zero7ctl", "-f", "-"}
	withDB, err := hasObject(p.Platform, "StatefulSet", DBStatefulSet)
	if err != nil {
		return err
	}
	var digests tlsDigests
	steps := []struct {
		stdin []byte
		args  []string
	}{
		{p.Namespaces, apply},
		// Jobs are immutable: remove the finished jobs of the last release first.
		{nil, []string{"-n", Namespace, "delete", "job", "-l", JobSelector, "--ignore-not-found", "--wait"}},
		{p.Platform, apply},
		// Clients connect at start: the event bus (possibly with a new certificate) first.
		{nil, []string{"-n", Namespace, "rollout", "status", "statefulset", "zero7-nats", "--timeout", k.RolloutTimeout.String()}},
		{nil, []string{"-n", Namespace, "wait", "--for=condition=complete", "job", "-l", DBSetupSelector, "--timeout", k.MigrationTimeout.String()}},
		{p.Migrations, apply},
		{nil, []string{"-n", Namespace, "wait", "--for=condition=complete", "job", "-l", MigrationSelector, "--timeout", k.MigrationTimeout.String()}},
		{p.Apps, apply},
		{nil, []string{"-n", Namespace, "rollout", "status", "deployment", "-l", PartOfSelector, "--timeout", k.RolloutTimeout.String()}},
	}
	if withDB {
		// A changed certificate or pg_hba.conf restarts the database: the migrations must not
		// start against the instance that is about to stop.
		wait := steps[4]
		wait.stdin, wait.args = nil, []string{"-n", Namespace, "rollout", "status", "statefulset", DBStatefulSet,
			"--timeout", k.RolloutTimeout.String()}
		steps = slices.Insert(steps, 4, wait)
	}
	for i, s := range steps {
		stdin := s.stdin
		if digests.nats != "" && stdin != nil {
			var err error
			if stdin, err = annotateTLS(stdin, digests); err != nil {
				return err
			}
		}
		if err := k.kubectl(ctx, stdin, s.args...); err != nil {
			return err
		}
		if i == 0 {
			// After the namespace exists: the event bus (and the database of the
			// postgres-statefulset component) and their clients need the certificates.
			var err error
			if digests.nats, err = k.ensureTLS(ctx, NATSTLSSecret, natsHosts, time.Now()); err != nil {
				return err
			}
			if withDB {
				if digests.db, err = k.ensureTLS(ctx, DBTLSSecret, dbHosts, time.Now()); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// NATSTLSAnnotation on the pod templates of NATS and the deployments carries the digest of
// the NATS certificate and CA: both read them only at start, so a renewed certificate rolls
// them out with the normal apply, and a retried deployment converges to the same state.
const NATSTLSAnnotation = "zero7.ch/nats-tls"

// DBTLSAnnotation does the same for the database certificate of the postgres-statefulset
// component (a renewal brings a new CA, which the clients read only at start).
const DBTLSAnnotation = "zero7.ch/db-tls"

// tlsDigests are the certificate digests of a rollout; db is empty without the
// postgres-statefulset component.
type tlsDigests struct{ nats, db string }

// annotateTLS sets NATSTLSAnnotation on the pod templates of all Deployments and of the
// NATS StatefulSet, and DBTLSAnnotation on the Deployments and the database StatefulSet.
func annotateTLS(manifests []byte, digests tlsDigests) ([]byte, error) {
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	var out bytes.Buffer
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			return out.Bytes(), nil
		}
		if err != nil {
			return nil, fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) == 0 {
			continue
		}
		root := doc.Content[0]
		kind, name := scalar(root, "kind"), scalar(mapping(root, "metadata"), "name")
		if meta := mapping(mapping(mapping(root, "spec"), "template"), "metadata"); meta != nil {
			if kind == "Deployment" || (kind == "StatefulSet" && name == "zero7-nats") {
				setAnnotation(meta, NATSTLSAnnotation, digests.nats)
			}
			if digests.db != "" && (kind == "Deployment" || (kind == "StatefulSet" && name == DBStatefulSet)) {
				setAnnotation(meta, DBTLSAnnotation, digests.db)
			}
		}
		b, err := yaml.Marshal(&doc)
		if err != nil {
			return nil, err
		}
		out.WriteString("---\n")
		out.Write(b)
	}
}

// ConfigAnnotation on a Deployment's pod template carries the digest of the ConfigMaps it
// reads: environment variables are read only at start, so changed settings (shop operator,
// URLs) roll the pods out with the release instead of waiting for the next restart.
const ConfigAnnotation = "zero7.ch/config"

// annotateConfig sets ConfigAnnotation on every Deployment (and the NATS StatefulSet) that
// references ConfigMaps of the same manifests (envFrom, valueFrom, volumes).
func annotateConfig(manifests []byte) ([]byte, error) {
	var docs []*yaml.Node
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) > 0 {
			docs = append(docs, &doc)
		}
	}
	data := map[string][]byte{}
	for _, d := range docs {
		root := d.Content[0]
		if scalar(root, "kind") != "ConfigMap" {
			continue
		}
		b, err := yaml.Marshal(mapping(root, "data"))
		if err != nil {
			return nil, err
		}
		data[scalar(mapping(root, "metadata"), "name")] = b
	}
	var out bytes.Buffer
	changed := false
	for _, d := range docs {
		root := d.Content[0]
		kind, name := scalar(root, "kind"), scalar(mapping(root, "metadata"), "name")
		// NATS reads its configuration (logins, permissions) only at start, like the services;
		// the database StatefulSet restarts for a changed pg_hba.conf.
		if kind == "Deployment" || (kind == "StatefulSet" && (name == "zero7-nats" || name == DBStatefulSet)) {
			template := mapping(mapping(root, "spec"), "template")
			names := map[string]bool{}
			configMapRefs(mapping(template, "spec"), names)
			sum := sha256.New()
			found := false
			for _, n := range slices.Sorted(maps.Keys(names)) {
				if b, ok := data[n]; ok {
					found = true
					fmt.Fprintf(sum, "%s\n%s\n", n, b)
				}
			}
			if meta := mapping(template, "metadata"); found && meta != nil {
				setAnnotation(meta, ConfigAnnotation, hex.EncodeToString(sum.Sum(nil))[:16])
				changed = true
			}
		}
		b, err := yaml.Marshal(d)
		if err != nil {
			return nil, err
		}
		out.WriteString("---\n")
		out.Write(b)
	}
	if !changed {
		return manifests, nil
	}
	return out.Bytes(), nil
}

// configMapRefs collects the names under configMapRef, configMapKeyRef and configMap keys.
func configMapRefs(n *yaml.Node, names map[string]bool) {
	if n == nil {
		return
	}
	if n.Kind == yaml.MappingNode {
		for i := 0; i+1 < len(n.Content); i += 2 {
			switch n.Content[i].Value {
			case "configMapRef", "configMapKeyRef", "configMap":
				if name := scalar(n.Content[i+1], "name"); name != "" {
					names[name] = true
				}
			}
			configMapRefs(n.Content[i+1], names)
		}
		return
	}
	for _, c := range n.Content {
		configMapRefs(c, names)
	}
}

// hasObject reports whether the manifests contain an object of kind with name.
func hasObject(manifests []byte, kind, name string) (bool, error) {
	dec := yaml.NewDecoder(bytes.NewReader(manifests))
	for {
		var doc yaml.Node
		err := dec.Decode(&doc)
		if errors.Is(err, io.EOF) {
			return false, nil
		}
		if err != nil {
			return false, fmt.Errorf("parse manifests: %w", err)
		}
		if len(doc.Content) == 0 {
			continue
		}
		root := doc.Content[0]
		if scalar(root, "kind") == kind && scalar(mapping(root, "metadata"), "name") == name {
			return true, nil
		}
	}
}

// HasDatabaseStatefulSet reports whether rendered manifests use the postgres-statefulset
// component.
func HasDatabaseStatefulSet(manifests []byte) (bool, error) {
	return hasObject(manifests, "StatefulSet", DBStatefulSet)
}
