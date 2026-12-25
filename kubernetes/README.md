# Deployment on Kubernetes

The same manifests run on **OpenShift/OKD, AKS, GKE and EKS**.
Everything platform-specific lives in `kubernetes/overlays/<target>` and the optional
components.

```
kubernetes/
├── base/            # cloud-neutral: api, worker, shop, pos-app, inventory, notification, pos, NATS,
│                    # migration and db-setup jobs, Gateway + HTTPRoutes, HPA, PDB, NetworkPolicies
├── addons/          # once per cluster: GatewayClass eg, ClusterIssuer letsencrypt
├── components/      # optional building blocks
│   ├── external-secrets     # secrets from Key Vault / Secret Manager / Secrets Manager / Vault
│   ├── cloudnative-pg       # PostgreSQL 19 in the cluster (OpenShift)
│   ├── postgres-statefulset # PostgreSQL 19 without an operator (one instance, nightly pg_dump)
│   ├── seaweedfs            # S3 object storage in the cluster (OpenShift, Azure)
│   ├── s3-keys(-from-store) # S3 with access keys instead of an IAM role
│   ├── db-ca-from-store     # CA certificate of managed databases
│   ├── openshift            # Routes and SCC-friendly security contexts
│   ├── appuio               # APPUiO Cloud on top of openshift (namespace labels, fair-use CPU requests)
│   └── small-quota          # small namespace quotas: one pod per workload, small volumes
└── overlays/{openshift,azure,gcp,aws}
```

`zero7ctl openshift setup` and `zero7ctl azure setup` do all of the steps below themselves (built-in Kubernetes
client, Kustomize and Helm; no `oc`, `kubectl` or `helm`). The manual steps are for other clusters (GKE, EKS, an AKS
from `tofu/azure`).

`zero7ctl deploy`, `render`, `capacity` and `kustomize <dir>` need no `kubectl` either (`render`, `capacity` and
`kustomize` need no cluster at all). `deploy` takes the login of `zero7ctl openshift login` or `azure setup` when
there is one (their own file wins over `KUBECONFIG`), else `KUBECONFIG` or `~/.kube/config`. Before working on another
cluster by hand, run `zero7ctl openshift logout`, or move away
`<user config folder>/zero7ctl/azure.kubeconfig` (never `azure teardown` for this: it deletes the
installation).

AKS from `tofu/azure` (local accounts off, Azure RBAC):
`az aks get-credentials -g <rg> -n $(tofu output -raw cluster_name)`, then
`kubelogin convert-kubeconfig -l azurecli`.

## Cluster add-ons (once per cluster)

```bash
helm repo add jetstack https://charts.jetstack.io
helm repo add external-secrets https://charts.external-secrets.io

# Envoy Gateway (Gateway API; brings the Gateway API CRDs), then its GatewayClass "eg"
helm install eg oci://docker.io/envoyproxy/gateway-helm --version v1.10.1 \
  -n envoy-gateway-system --create-namespace
kubectl apply -f kubernetes/addons/gatewayclass.yml

# cert-manager with Gateway API support (after the CRDs above), then the ClusterIssuer
# "letsencrypt" (HTTP-01 through the Gateway zero7)
helm install cert-manager jetstack/cert-manager --version v1.22.0 -n cert-manager --create-namespace \
  --set crds.enabled=true --set config.gatewayAPI.enabled=true
kubectl apply -f kubernetes/addons/clusterissuer-letsencrypt.yml

# Cloud: External Secrets Operator with the workload identity from `tofu output`
helm install external-secrets external-secrets/external-secrets --version 3.0.0 -n external-secrets --create-namespace \
  --set serviceAccount.annotations."azure\.workload\.identity/client-id"=<eso_client_id> \
  --set-string podLabels."azure\.workload\.identity/use"=true     # Azure (label values are strings)
#  --set serviceAccount.annotations."iam\.gke\.io/gcp-service-account"=<eso_service_account>   # GCP
#  --set serviceAccount.annotations."eks\.amazonaws\.com/role-arn"=<eso_role_arn>              # AWS

# OpenShift: CloudNativePG from OperatorHub (runs in openshift-operators; the
# overlay's NetworkPolicy expects it there)
```

### PostgreSQL without an operator

Where CloudNativePG cannot be installed (e.g. a managed OpenShift without cluster rights), the
`openshift` overlay can use the `postgres-statefulset` component instead: in the
overlay's `kustomization.yml` replace `components/cloudnative-pg` with
`components/postgres-statefulset`, enable the `zero7-db-admin` entry of the `secretGenerator` and
fill `db-admin.env` from `db-admin.env.example` (`zero7ctl secret`). The commerce database then
lives in this database too: set a new `DB_PASSWORD` in `secrets.env` (`zero7ctl secret`); the
db-setup job refuses an empty value and the old template value of the CloudNativePG overlays.

|           | CloudNativePG                               | postgres-statefulset                                                                                                  |
| --------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Instances | 2 (automatic failover)                      | 1 (restarts on another node)                                                                                          |
| Backups   | point-in-time recovery to S3 (to configure) | nightly `pg_dump` per database on a volume of its own, 14 days; the four dumps are not one point in time              |
| TLS       | certificates of the operator                | private CA from `zero7ctl deploy` (secret `zero7-db-tls`), renewed like the NATS certificate; cert-manager for GitOps |
| Needs     | the operator (cluster rights)               | nothing beyond the namespace                                                                                          |

The backup volume is in the same cluster: copy the dumps off it as well (volume snapshots or a job
of the platform). Restore with the suspended CronJob `zero7-db-restore` (newest backup; another
one with `RESTORE_STAMP`, a directory name on the volume). The job checks every archive, restores
each database into a new one and swaps all four in one transaction only when every restore
succeeded; the previous state stays as `<db>_before_restore` until the next restore. It refuses
while a service is connected. The deployments have no fixed replica count (autoscaler): note the
current counts and set them again afterwards, a rollout does not do it.

```sh
kubectl -n zero7 get deployment -o custom-columns=NAME:.metadata.name,REPLICAS:.spec.replicas
kubectl -n zero7 scale deployment zero7-api zero7-worker zero7-inventory zero7-notification zero7-pos --replicas=0
kubectl -n zero7 create job --from=cronjob/zero7-db-restore zero7-db-restore-1
kubectl -n zero7 wait --for=condition=complete job/zero7-db-restore-1 --timeout=30m
kubectl -n zero7 logs job/zero7-db-restore-1   # "restore <stamp> done"
zero7ctl deploy <target> --tag <git-sha>   # migrations of the running release
kubectl -n zero7 scale deployment zero7-api --replicas=<noted count>   # each of the five
```

The rollout runs the migrations of the running release first: an older backup lacks the tables
of later migrations. It waits for the apps, which stay at 0 until scaled.

The dumps of the four databases are taken one after the other: events between them (a sale and
its stock movement) can be in one dump and not yet in the next. After a restore, check the stock
of the articles sold around the time of the backup (inventory) against the receipts (pos). For
an older backup, set the variable on a job created from the CronJob before it starts, e.g. with
`kubectl create job ... --dry-run=client -o yaml`, editing `RESTORE_STAMP` and applying the file.

OpenShift brings its own router (Routes) and certificates; Envoy Gateway and cert-manager are not
needed there. The Envoy proxies run in `envoy-gateway-system`; the NetworkPolicy `allow-from-ingress`
admits only the proxies of the Gateway `zero7`. Rate limiting per client address needs the real client
address: Envoy Gateway's load balancer Service keeps it (`externalTrafficPolicy: Local`).

### Managed OpenShift with a quota (APPUiO Cloud)

A project on a managed platform has a quota per namespace or organisation. `zero7ctl capacity <target>`
estimates the requests of the rendered target: at the autoscalers' minimum, and the peak of a release
with every workload at its maximum plus the larger of its two phases (the jobs, then the extra pods
of the rolling updates) and a scheduled backup. With a quota below that, the platform refuses new
pods: the autoscalers cannot scale out and rollouts wait for room.

- `components/small-quota`: one pod per workload (autoscalers fixed at one, PodDisruptionBudgets that
  still allow a node drain), one database instance and small volumes (for new installations:
  volume claims of StatefulSets cannot be changed later). With `postgres-statefulset` about 2.7 GiB
  memory requests in operation, about 4.5 GiB at the peak of a release, and 19 GiB storage. With a
  4 GiB quota, a release rolls the apps out one after the other as room frees up: give
  `zero7ctl deploy` a longer `--timeout`.
- `components/appuio` (APPUiO Cloud, after `components/openshift`): the namespace without own labels
  (the platform refuses them and sets pod security itself) and CPU requests at the fair-use ratio of
  about 5 GiB memory per core; requests above it are billed.
- Without cluster rights, CloudNativePG from OperatorHub is not available: use
  `postgres-statefulset` (above).

## Roll out

OpenShift and OKD: `zero7ctl openshift setup` does steps 1 to 5 for a demo installation (see the
[main README](../README.md#2-openshift--okd)); its working copy in `./zero7-openshift` is the overlay to edit
for more. `zero7ctl seed <target>` runs step 5 (`--sample --api-url …` adds the sample stock).

1. Replace the placeholders in the overlay (domains, values from `tofu output`). Mail: set `SMTP_HOST`,
   `SMTP_USER` and `EMAIL_FROM` in the ConfigMap `zero7-api` (read by api and notification; password: secret
   `zero7-smtp`), or `EMAIL_DISABLED: 'true'`; api and notification refuse to start with neither. Set the
   operator details in the ConfigMap `zero7-shop` (`STORE_LEGAL_NAME`, `STORE_EMAIL`, optional phone, UID and
   representative; shown in imprint, privacy policy and terms; the shop does not start without name
   and e-mail). The images come
   from `ghcr.io/benascode/zero-7`; GitHub publishes new packages as private: set the
   GHCR packages to public once (package settings), or give the cluster a pull secret for GHCR attached
   to the ServiceAccounts.
2. OpenShift: copy each `*.env.example` in the overlay to `*.env` (never commit them).
   Clouds with an SMTP password in the vault (tofu `smtp_password`): enable the component
   `external-secrets-smtp` in the overlay (without the vault entry it would stay unready).
3. Check: `zero7ctl render <target> --tag <git-sha>`; against a namespace quota:
   `zero7ctl capacity <target> --tag <git-sha>`
4. Roll out with `zero7ctl deploy <target> --tag <git-sha>`. The tool applies the namespace and the
   platform services, runs the database setup job, then the migrations, then the apps, and waits
   for every rollout. With `--dry-run` it only prints the steps.

   Instead of `zero7ctl deploy`, the cluster can pull releases itself (GitOps, below).

5. Base data once (idempotent): `zero7ctl seed <target>`. Demo installations add the fictional sample stock with
   `--sample --api-url https://api.<domain>`, signed in as `superadmin` with the password in `ZERO7_ADMIN_PASSWORD`
   (set it from the vault or a password manager, not typed into the shell history).
6. Online payment (optional): the secret `zero7-stripe` with `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and
   `STRIPE_PUBLISHABLE_KEY` (test keys for the free test mode, from the vault through External Secrets in the
   clouds). The pods read it only at start: restart them and wait
   (`kubectl -n zero7 rollout restart deploy/zero7-api deploy/zero7-worker deploy/zero7-shop`, then
   `kubectl -n zero7 rollout status deploy/zero7-api`), then run step 5 again; it switches the Stripe payment
   method on in the shop. The same restart after rotating the keys. Demo installations set
   `PAYMENT_DEMO: 'true'` in the API ConfigMap instead.
   The accounts of the books export are in the ConfigMap `zero7-pos`.

Scaling (HPAs, peak days) and the load test are described in
[`docs/operations/load-and-scaling.md`](../docs/operations/load-and-scaling.md).

## GitOps (Argo CD or Flux)

With GitOps nothing outside the cluster needs the Kubernetes API: the workflow **Release**
(`.github/workflows/release.yml`, run by hand with target and commit SHA) checks the image
signatures, renders the target with `zero7ctl gitops` and pushes the result to the branch
`gitops/<target>`. GitHub-hosted runners can release this way; `api_allowed_cidrs` of the cloud
stacks only needs the admins' networks.

The release keeps the order of `zero7ctl deploy`: `10-namespace`, `20-platform`, `30-db-setup`,
`40-migrations`, `50-apps`. Images are pinned to the verified digests (`RELEASE.yml`). Jobs are
replaced when their spec changes, so every release runs its migrations. The NATS certificate comes
from cert-manager (component `gitops`, private CA); a reloader sidecar makes NATS load a renewed
certificate.

Cluster add-ons: cert-manager (also on OpenShift: the cert-manager Operator for Red Hat OpenShift),
External Secrets, and Argo CD or Flux with read access to the repository (deploy key).

- **Argo CD:** one Application with the branch `gitops/<target>` and path `/`. The sync waves keep the
  order, Argo CD waits until each wave is healthy (jobs complete).
- **Flux:** a GitRepository `zero7-release` (namespace `flux-system`) on the branch `gitops/<target>`,
  then once `kubectl apply -f flux/kustomizations.yml` from that branch: one Kustomization per phase,
  each depends on the one before and waits until it is ready.

```bash
flux create source git zero7-release --url=ssh://git@github.com/benascode/zero-7 \
  --branch=gitops/aws --secret-ref=zero7-deploy-key
```

A Git repository must not hold secrets: `zero7ctl gitops` refuses manifests with Secrets. The cloud
overlays get them through External Secrets. OpenShift: replace the `secretGenerator` of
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
- Secrets never in Git: from the vault (External Secrets) or, on OpenShift, from local files.
- Images are distroless or minimal, pinned by digest, scanned by Trivy in CI with SBOM and
  provenance attestations.
