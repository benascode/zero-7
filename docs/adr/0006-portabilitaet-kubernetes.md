# ADR-0006: Plattformunabhängig mit Kubernetes und offenen Standards

- Status: angenommen
- Datum: 2026-11-09
- Ersetzt: ADR-0002 (Azure Container Apps), ADR-0005 (Front Door)

## Kontext

zero-7 will jederzeit zwischen Azure, Google Cloud, AWS und eigenem Rechenzentrum wechseln können,
ohne die Anwendung umzubauen.

## Entscheid

1. **Laufzeit:** Kubernetes überall. Ein Satz Kustomize-Manifeste (`deploy/k8s/base`), pro Plattform ein
   kleines Overlay. Kustomize statt Helm: keine Templatesprache, Overlays zeigen genau, was pro Plattform anders ist.
2. **Nur offene Schnittstellen in der App:**

   | Bedarf            | Standard                     | Austauschbar gegen                                            |
   | ----------------- | ---------------------------- | ------------------------------------------------------------- |
   | Datenbank         | PostgreSQL 16 + TLS          | Azure Flexible, Cloud SQL, RDS, CloudNativePG                 |
   | Produktbilder     | S3-API                       | AWS S3, Cloud Storage, SeaweedFS, Ceph, R2                    |
   | Secrets           | Kubernetes-Secret            | via ESO aus Key Vault, Secret Manager, Secrets Manager, Vault |
   | Cloud-Zugriff     | Workload Identity (OIDC)     | Azure WI, GKE WI, AWS IRSA                                    |
   | Beobachtbarkeit   | OpenTelemetry (OTLP)         | Grafana, Jaeger, Azure Monitor, Cloud Trace, X-Ray            |
   | E-Mail            | SMTP                         | beliebiger Anbieter                                           |
   | Eingang/TLS       | ingress-nginx + cert-manager | Gateway API, Cloud-Loadbalancer                               |
   | Mitarbeiter-Login | OIDC (geplant)               | Entra ID, Google, Keycloak, Zitadel                           |
   | Images            | OCI-Registry (GHCR)          | ACR, Artifact Registry, ECR, Harbor                           |

3. **Infrastruktur als Code mit OpenTofu** (Open Source, MPL-2.0) statt Bicep: ein Werkzeug für alle Clouds,
   verschlüsselter State.

## Konsequenzen

- Mehr Betriebswissen nötig (Kubernetes). Ausgleich: verwaltete Cluster (AKS/GKE Autopilot/EKS Auto Mode)
  und GitOps.
- Auf Azure läuft der Objektspeicher im Cluster (SeaweedFS), weil Azure Blob kein S3 spricht.
- Plattformwechsel = Daten umziehen (pg_dump, rclone) + Overlay ausrollen + DNS. Kein Code-Umbau.
- Die WAF ist nicht mehr fest an Azure Front Door gebunden; Rate Limiting im Ingress, eine vorgelagerte WAF
  (Cloudflare, Cloud Armor, AWS WAF, Front Door) bleibt optional pro Plattform.
