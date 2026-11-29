# Deployment auf Kubernetes

Die gleichen Manifeste laufen auf **AKS, GKE, EKS und On-Prem** (k3s, RKE2, Talos, OpenShift mit Anpassungen).
Plattformspezifisches steckt nur in `k8s/overlays/<plattform>`.

```
deploy/k8s/
├── base/            # cloud-neutral: api, worker, shop, kasse, Migrations-Job, Ingress, HPA, PDB, NetworkPolicies
├── components/      # zuschaltbare Bausteine
│   ├── external-secrets     # Secrets aus Key Vault / Secret Manager / Secrets Manager / Vault
│   ├── cloudnative-pg       # PostgreSQL im Cluster (On-Prem)
│   ├── seaweedfs            # S3-Objektspeicher im Cluster (On-Prem, Azure)
│   ├── s3-keys(-from-store) # S3 mit Schlüsseln statt IAM-Rolle
│   └── db-ca-from-store     # CA-Zertifikat verwalteter Datenbanken
└── overlays/{onprem,azure,gcp,aws}
```

## Cluster-Grundausstattung (einmalig, überall gleich)

```bash
helm repo add ingress-nginx https://kubernetes.github.io/ingress-nginx
helm repo add jetstack https://charts.jetstack.io
helm repo add external-secrets https://charts.external-secrets.io
helm repo add cnpg https://cloudnative-pg.github.io/charts

helm install ingress-nginx ingress-nginx/ingress-nginx -n ingress-nginx --create-namespace
helm install cert-manager jetstack/cert-manager -n cert-manager --create-namespace --set crds.enabled=true
# danach ClusterIssuer "letsencrypt" anlegen (HTTP-01 über ingress-nginx)

# Cloud: External Secrets Operator mit Workload Identity des Tofu-Outputs
helm install external-secrets external-secrets/external-secrets -n external-secrets --create-namespace \
  --set serviceAccount.annotations."azure\.workload\.identity/client-id"=<eso_client_id> \
  --set podLabels."azure\.workload\.identity/use"=true            # Azure
#  --set serviceAccount.annotations."iam\.gke\.io/gcp-service-account"=<eso_service_account>   # GCP
#  --set serviceAccount.annotations."eks\.amazonaws\.com/role-arn"=<eso_role_arn>              # AWS

# On-Prem: PostgreSQL-Operator
helm install cnpg cnpg/cloudnative-pg -n cnpg-system --create-namespace
```

## Ausrollen

1. Platzhalter im Overlay ersetzen (Domains, Werte aus `tofu output`). Die Images kommen aus der privaten
   GitLab Container Registry: im Cluster ein Pull-Secret mit einem Deploy-Token (`read_registry`) anlegen und
   an die ServiceAccounts hängen (noch nicht Teil der Manifeste).
2. On-Prem: `secrets.env.example` → `secrets.env`, `s3.env.example` → `s3.env` (nicht einchecken).
3. Prüfen: `kustomize build deploy/k8s/overlays/<plattform>`
4. Ausrollen:
   - **GitOps (empfohlen):** Argo CD oder Flux auf `deploy/k8s/overlays/<plattform>` zeigen lassen.
     Die Migration läuft als PreSync-Hook.
   - **kubectl:** `deploy/k8s/deploy.sh <plattform> registry.gitlab.com/fs167/zero-7 <git-sha>`
5. Grunddaten einmalig: `kubectl -n zero7 exec deploy/zero7-api -- node dist/scripts/populate.js`

## Plattform wechseln

1. Neuen Cluster und Tofu-Stack der Zielplattform bereitstellen.
2. Daten umziehen: `pg_dump`/`pg_restore` der Datenbank, Bilder mit `rclone sync` von S3 zu S3.
3. Overlay der Zielplattform ausrollen, DNS umstellen.

Die Anwendung und die Images bleiben dabei unverändert.

## Sicherheit im Cluster

- Namespace mit Pod Security Standard **restricted**: kein root, keine Privilegien, Read-only-Dateisystem.
- NetworkPolicies: eingehender Verkehr standardmässig verboten, nur Ingress → Apps, Shop → API, Apps → DB/S3.
- Secrets nie im Git: aus dem Tresor (ESO) oder On-Prem aus lokaler Datei.
- Images aus der GitLab Container Registry, mit SBOM und Provenance (siehe `.gitlab-ci.yml`); Signatur noch offen
  (siehe `SECURITY.md`).
