# Deployment on Kubernetes

The same manifests run on **AKS, GKE, EKS, OpenShift and on-prem** (k3s, RKE2, Talos).
Everything platform-specific lives in `kubernetes/overlays/<target>` and the optional
components.

```
kubernetes/
├── base/            # cloud-neutral: api, worker, shop, pos-app, inventory, notification, pos, NATS,
│                    # migration and db-setup jobs, Gateway + HTTPRoutes, HPA, PDB, NetworkPolicies
├── components/      # optional building blocks
│   ├── external-secrets     # secrets from Key Vault / Secret Manager / Secrets Manager / Vault
│   ├── cloudnative-pg       # PostgreSQL 19 in the cluster (on-prem, OpenShift)
│   ├── seaweedfs            # S3 object storage in the cluster (on-prem, Azure, OpenShift)
│   ├── s3-keys(-from-store) # S3 with access keys instead of an IAM role
│   ├── db-ca-from-store     # CA certificate of managed databases
│   └── openshift            # Routes and SCC-friendly security contexts
└── overlays/{aws,azure,gcp,onprem,openshift}
```

## Cluster add-ons (once per cluster)

```bash
helm repo add jetstack https://charts.jetstack.io
helm repo add external-secrets https://charts.external-secrets.io
helm repo add cnpg https://cloudnative-pg.github.io/charts

# Envoy Gateway (Gateway API; brings the Gateway API CRDs), then its GatewayClass "eg"
helm install eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.1 \
  -n envoy-gateway-system --create-namespace
kubectl apply -f - <<'YAML'
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata: { name: eg }
spec: { controllerName: gateway.envoyproxy.io/gatewayclass-controller }
YAML

# cert-manager with Gateway API support (after the CRDs above), then the ClusterIssuer
# "letsencrypt" with the HTTP-01 solver through the Gateway:
#   solvers: [{ http01: { gatewayHTTPRoute: { parentRefs: [{ kind: Gateway, name: zero7, namespace: zero7 }] } } }]
helm install cert-manager jetstack/cert-manager -n cert-manager --create-namespace \
  --set crds.enabled=true --set config.gatewayAPI.enabled=true

# Cloud: External Secrets Operator with the workload identity from `tofu output`
helm install external-secrets external-secrets/external-secrets -n external-secrets --create-namespace \
  --set serviceAccount.annotations."azure\.workload\.identity/client-id"=<eso_client_id> \
  --set-string podLabels."azure\.workload\.identity/use"=true     # Azure (label values are strings)
#  --set serviceAccount.annotations."iam\.gke\.io/gcp-service-account"=<eso_service_account>   # GCP
#  --set serviceAccount.annotations."eks\.amazonaws\.com/role-arn"=<eso_role_arn>              # AWS

# On-prem and OpenShift: PostgreSQL operator
helm install cnpg cnpg/cloudnative-pg -n cnpg-system --create-namespace   # on-prem
# OpenShift: CloudNativePG from OperatorHub instead (runs in openshift-operators; the
# overlay's NetworkPolicy expects it there)
```

OpenShift brings its own router (Routes) and certificates; Envoy Gateway and cert-manager are not
needed there. The Envoy proxies run in `envoy-gateway-system`; the NetworkPolicy `allow-from-ingress`
admits only the proxies of the Gateway `zero7`. Rate limiting per client address needs the real client
address: Envoy Gateway's load balancer Service keeps it (`externalTrafficPolicy: Local`).

## Roll out

1. Replace the placeholders in the overlay (domains, values from `tofu output`). Mail: set `SMTP_HOST`,
   `SMTP_USER` and `EMAIL_FROM` in the ConfigMap `zero7-api` (read by api and notification; password: secret
   `zero7-smtp`), or `EMAIL_DISABLED: 'true'`; api and notification refuse to start with neither. Set the
   operator details in the ConfigMap `zero7-shop` (`STORE_LEGAL_NAME`, `STORE_EMAIL`, optional phone, UID and
   representative; shown in imprint, privacy policy and terms; the shop does not start without name
   and e-mail). The images come
   from `ghcr.io/benascode/zero-7`; GitHub publishes new packages as private: set the
   GHCR packages to public once (package settings), or give the cluster a pull secret for GHCR attached
   to the ServiceAccounts.
2. On-prem and OpenShift: copy each `*.env.example` in the overlay to `*.env` (never commit them).
   Clouds with an SMTP password in the vault (tofu `smtp_password`): enable the component
   `external-secrets-smtp` in the overlay (without the vault entry it would stay unready).
3. Check: `zero7ctl render <target> --tag <git-sha>`
4. Roll out with `zero7ctl deploy <target> --tag <git-sha>`. The tool applies the namespace and the
   platform services, runs the database setup job, then the migrations, then the apps, and waits
   for every rollout. With `--dry-run` it only prints the steps.

   Instead of `zero7ctl deploy`, the cluster can pull releases itself (GitOps, below).

5. Base data once (idempotent): `kubectl -n zero7 exec deploy/zero7-api -- /nodejs/bin/node dist/scripts/populate.js`
6. Online payment (optional): the secret `zero7-stripe` with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and
   `STRIPE_PUBLISHABLE_KEY` (test keys for the free test mode, from the vault through External Secrets in the
   clouds). The pods read it only at start: restart them and wait
   (`kubectl -n zero7 rollout restart deploy/zero7-api deploy/zero7-worker deploy/zero7-shop`, then
   `kubectl -n zero7 rollout status deploy/zero7-api`), then run step 5 again; it switches the Stripe payment
   method on in the shop. The same restart after rotating the keys. Demo installations set
   `PAYMENT_DEMO: 'true'` in the API ConfigMap instead.

Scaling (HPAs, peak days) and the load test are described in
[`docs/operations/load-and-scaling.md`](../docs/operations/load-and-scaling.md).

## GitOps (Argo CD or Flux)

With GitOps nothing outside the cluster needs the Kubernetes API: the workflow **Release**
(`.github/workflows/release.yml`, run by hand with target and commit SHA) checks the image
signatures, renders the target with `zero7ctl gitops` and pushes the result to the branch
`gitops/<target>`. GitHub-hosted runners can release this way; `api_allowed_cidrs` of the cloud
stacks only needs the admins' networks.

The release keeps the order of `zero7ctl deploy`: `10-namespace`, `20-platform`, `30-db-setup`,
`40-migrations`, `50-apps`. Images are pinned to the verified digests (`RELEASE.yaml`). Jobs are
replaced when their spec changes, so every release runs its migrations. The NATS certificate comes
from cert-manager (component `gitops`, private CA); a reloader sidecar makes NATS load a renewed
certificate.

Cluster add-ons: cert-manager (also on OpenShift: the cert-manager Operator for Red Hat OpenShift),
External Secrets, and Argo CD or Flux with read access to the repository (deploy key).

- **Argo CD:** one Application with the branch `gitops/<target>` and path `/`. The sync waves keep the
  order, Argo CD waits until each wave is healthy (jobs complete).
- **Flux:** a GitRepository `zero7-release` (namespace `flux-system`) on the branch `gitops/<target>`,
  then once `kubectl apply -f flux/kustomizations.yaml` from that branch: one Kustomization per phase,
  each depends on the one before and waits until it is ready.

```bash
flux create source git zero7-release --url=ssh://git@github.com/benascode/zero-7 \
  --branch=gitops/aws --secret-ref=zero7-deploy-key
```

A Git repository must not hold secrets: `zero7ctl gitops` refuses manifests with Secrets. The cloud
overlays get them through External Secrets. On-prem and OpenShift: replace the `secretGenerator` of
the overlay by the components `external-secrets` and `s3-keys-from-store` and add a
ClusterSecretStore `zero7-store` for Vault or OpenBao, as the cloud overlays do with their vaults.

## Switch platform

1. Provide the cluster and the OpenTofu stack of the target platform.
2. Move the data: `pg_dump`/`pg_restore` per database (zero7, inventory, notification, pos),
   images with `rclone sync` from S3 to S3. Restore with the database admin login (e.g.
   `zero7admin` of the cloud stacks) into the empty databases; the db-setup job of the next
   rollout hands every object the admin login owns in a service database to that service's
   login. The same applies to an existing installation that ran the app with the admin login.
   Objects of other roles are reported in the job log and left alone (`pg_restore --no-owner`
   avoids them).
3. Roll out the target overlay, switch DNS.

The application and the images stay the same.

## Security in the cluster

- Namespace with Pod Security Standard **restricted**: no root, no privileges, read-only root file
  system, seccomp `RuntimeDefault`.
- NetworkPolicies: ingress denied by default; only ingress → apps, shop/inventory/pos → API,
  apps → database, NATS and S3.
- One database and login per service; the db-setup job creates them idempotently.
- Secrets never in Git: from the vault (External Secrets) or, on-prem, from local files.
- Images are distroless or minimal, pinned by digest, scanned by Trivy in CI with SBOM and
  provenance attestations.
