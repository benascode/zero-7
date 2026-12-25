# Infrastructure (OpenTofu)

One small stack per cloud that provides only what Kubernetes cannot do itself: the cluster, a
managed database, object storage, a secret vault and the identities between them. The
application is rolled out the same way everywhere with `zero7ctl deploy <target>`
(see [`kubernetes/README.md`](../kubernetes/README.md)).

| Stack        | Cluster       | Database            | Object storage            | Secrets         | Region            |
| ------------ | ------------- | ------------------- | ------------------------- | --------------- | ----------------- |
| `tofu/azure` | AKS           | PostgreSQL Flexible | SeaweedFS in the cluster¹ | Key Vault       | Switzerland North |
| `tofu/gcp`   | GKE Autopilot | Cloud SQL           | Cloud Storage (HMAC)      | Secret Manager  | europe-west6      |
| `tofu/aws`   | EKS Auto Mode | RDS                 | S3 (IRSA, no static keys) | Secrets Manager | eu-central-2      |

¹ Azure Blob does not speak S3. SeaweedFS (Apache-2.0) in the cluster keeps the app portable.

**Azure without tofu:** `zero7ctl azure setup` creates the same resources from an ARM template
(`go/internal/azure/zero7.json`) through the Azure SDK, with the state in Azure. The two definitions
describe one infrastructure: a change to `tofu/azure` belongs into `zero7.json` as well, and back.

All stacks store the secrets under **the same names** (`zero7-db-password`, `zero7-cookie-secret`,
`zero7-inventory-db-password`, …). Switching clouds therefore only changes the
`ClusterSecretStore` in the overlay.

**Secret rotation (Azure):** the Key Vault secrets carry the due date `var.secret_expiration`.
`zero7ctl azure rotate` renews a setup of `zero7ctl`. With tofu, outside opening hours, in this order:

1. `tofu apply` with `-replace=random_password.<name>` for every password and a new `secret_expiration`.
2. Let External Secrets read the vault now: give every ExternalSecret in `zero7` a new annotation
   `force-sync=<timestamp>` and wait until their Secrets hold the new values (they refresh hourly).
3. `zero7ctl deploy azure --tag <release>`: the job `zero7-db-setup` sets the database logins.
4. Restart NATS and SeaweedFS, wait until they are ready, then restart the deployments.
5. Change the `superadmin` password in the dashboard (Vendure reads `SUPERADMIN_PASSWORD` only at
   the first start).

The managed databases run PostgreSQL `var.postgres_major` (default 18, the newest version the
three clouds offer in the Swiss regions); local development and CloudNativePG run 19.

## Apply

```bash
cd tofu/<azure|gcp|aws>
export TF_VAR_state_passphrase='…'          # the state is encrypted (it holds secrets)
tofu init -backend-config=backend.hcl       # remote state: storage account / GCS / S3
tofu plan -out zero7.plan -var environment=staging -var 'api_allowed_cidrs=["203.0.113.10/32"]'   # see variables.tf
tofu apply zero7.plan                       # exactly the reviewed plan
tofu output                                 # copy the values into kubernetes/overlays/<cloud>
```

Azure also needs `-var secret_expiration=<date>` (RFC 3339, at most a year ahead): the due date of the
Key Vault secrets.

Azure into an existing resource group: `-var resource_group_name=<rg>` (the stack then does not manage the group).
Only for new stacks: a stack that created its group would plan to delete it; read the plan.

The Kubernetes API (and on Azure the Key Vault) is reachable only from `api_allowed_cidrs`, e.g. the
admins' office. Releases need no access: the workflow **Release** pushes them to a Git branch and
Argo CD or Flux in the cluster applies them (GitOps, see `kubernetes/README.md`). `tofu apply` itself
runs from an allowed network (on Azure it writes the generated passwords into the Key Vault).

Encryption with a project key in every cloud (a few francs a month): on AWS a KMS key for the assets
bucket and RDS Performance Insights, with access logs of the bucket in a separate log bucket (180
days); on Azure a Key Vault key for the node disks (disk encryption set, new key version every year)
and the Azure Policy add-on; on GCP a Cloud KMS key for the assets bucket (rotated every 90 days).

## Upgrading a stack of the old `infra/tofu`

The stacks moved from `infra/tofu/<cloud>` to `tofu/<cloud>`; `tofu init` with the same backend
settings keeps the state. Always read the plan first:

- **Azure, GCP:** the commerce database (and on GCP its login) is no longer managed here; `removed`
  blocks forget it without dropping data, and the db-setup job takes it over (see
  `kubernetes/README.md`, existing databases). On GCP the old login `zero7` was created by Cloud SQL
  with administrative rights; take them away once as `zero7admin` (psql on the instance):
  `REVOKE cloudsqlsuperuser FROM zero7; ALTER ROLE zero7 NOCREATEDB NOCREATEROLE;`, and check with
  `\du zero7`.
- **Azure:** node disk encryption replaces the AKS cluster. Keep the existing cluster with
  `-var node_disk_encryption=false` in the saved plan (see Apply) or in a private
  `terraform.tfvars`; switch it on with a new cluster.
- **Azure, GCP:** the old stacks ran PostgreSQL 16, the default is now 18. Keep
  `postgres_major = "16"` for this transition (saved plan or `terraform.tfvars`); upgrade the major
  version afterwards as its own step, with a backup, a maintenance window and a test on a copy first.
- **AWS:** the administrative login is now `zero7admin` (the commerce service has its own login
  `zero7`), which replaces the RDS instance. Production has deletion protection, so the plan stops:
  take a `pg_dump`, create the new stack and restore the data into it before switching (a dump also
  moves the data from the old PostgreSQL 16 to 18; an RDS snapshot would keep 16).

## OpenShift / OKD

No OpenTofu needed: the cluster exists. Continue with
[`kubernetes/README.md`](../kubernetes/README.md). Set up CloudNativePG backups to an external
S3 target (see `kubernetes/components/cloudnative-pg/cluster.yml`).

## Security checks

`tofu validate` and the Trivy misconfiguration scan run in CI. Accepted findings are listed with
their reason in [`ci/trivyignore.yml`](../ci/trivyignore.yml): the public but CIDR-restricted API
endpoints, node egress, IAM database auth, the S3 key type, deletion protection on staging and
Azure Monitor. Before the first production `apply` of a cloud, roll out once into an empty test
account.
