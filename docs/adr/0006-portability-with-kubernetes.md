# ADR-0006: Platform independence with Kubernetes and open standards

- Status: accepted
- Date: 2026-11-09
- Supersedes: ADR-0002 (Azure Container Apps), ADR-0005 (Front Door)

## Context

zero-7 wants to be able to move between Azure, Google Cloud, AWS and its own data centre at any time without
rebuilding the application.

## Decision

1. **Runtime:** Kubernetes everywhere. One set of Kustomize manifests (`kubernetes/base`), one small overlay per
   platform. Kustomize instead of Helm: no template language, overlays show exactly what differs per platform.
   OpenShift and a single host with Docker Compose were added later as further targets.
2. **Only open interfaces in the app:**

   | Need           | Standard                                   | Interchangeable with                                       |
   | -------------- | ------------------------------------------ | ---------------------------------------------------------- |
   | Database       | PostgreSQL + TLS                           | Azure Flexible, Cloud SQL, RDS, CloudNativePG              |
   | Product images | S3 API                                     | AWS S3, Cloud Storage, SeaweedFS, Ceph, R2                 |
   | Secrets        | Kubernetes Secret                          | ESO from Key Vault, Secret Manager, Secrets Manager, Vault |
   | Cloud access   | Workload identity (OIDC)                   | Azure WI, GKE WI, AWS IRSA                                 |
   | Observability  | OpenTelemetry (OTLP)                       | Grafana, Jaeger, Azure Monitor, Cloud Trace, X-Ray         |
   | E-mail         | SMTP                                       | any provider                                               |
   | Ingress/TLS    | Envoy Gateway (Gateway API) + cert-manager | OpenShift routes, cloud load balancers                     |
   | Staff sign-in  | OIDC (planned)                             | Entra ID, Google, Keycloak, Zitadel                        |
   | Images         | OCI registry (GHCR)                        | ACR, Artifact Registry, ECR, Harbor                        |

3. **Infrastructure as code with OpenTofu** (open source, MPL-2.0) instead of Bicep: one tool for all clouds,
   encrypted state.

## Consequences

- More operations knowledge needed (Kubernetes). Offset: managed clusters (AKS/GKE Autopilot/EKS Auto Mode) and
  GitOps.
- On Azure the object store runs in the cluster (SeaweedFS), because Azure Blob does not speak S3.
- Changing platform = moving data (pg_dump, rclone) + rolling out an overlay + DNS. No code changes.
- The WAF is no longer tied to Azure Front Door; rate limiting in the gateway, an upstream WAF (Cloudflare,
  Cloud Armor, AWS WAF, Front Door) stays optional per platform.
