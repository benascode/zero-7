# Infrastruktur (OpenTofu)

Pro Plattform ein schlanker Stack, der nur das bereitstellt, was Kubernetes nicht selbst kann:
Cluster, verwaltete Datenbank, Objektspeicher, Tresor und die Identitäten dazwischen.
Die Anwendung selbst wird überall identisch mit `deploy/k8s` ausgerollt.

| Stack        | Cluster            | Datenbank                | Objektspeicher            | Secrets                         | Region            |
| ------------ | ------------------ | ------------------------ | ------------------------- | ------------------------------- | ----------------- |
| `tofu/azure` | AKS                | PostgreSQL Flexible      | SeaweedFS im Cluster¹     | Key Vault                       | Switzerland North |
| `tofu/gcp`   | GKE Autopilot      | Cloud SQL                | Cloud Storage (HMAC)      | Secret Manager                  | europe-west6      |
| `tofu/aws`   | EKS Auto Mode      | RDS                      | S3 (IRSA, ohne Schlüssel) | Secrets Manager                 | eu-central-2      |
| On-Prem      | k3s / RKE2 / Talos | CloudNativePG im Cluster | SeaweedFS im Cluster      | lokale Datei oder Vault/OpenBao | eigenes RZ        |

¹ Azure Blob spricht kein S3. SeaweedFS (Apache-2.0) im Cluster hält die App portabel.

Alle Stacks legen die Secrets unter **denselben Namen** ab (`zero7-db-password`, `zero7-cookie-secret`, …).
Ein Wechsel betrifft deshalb nur den `ClusterSecretStore` im Overlay.

## Anwenden

```bash
cd infra/tofu/<azure|gcp|aws>
export TF_VAR_state_passphrase='…'          # State ist verschlüsselt (enthält Secrets)
tofu init -backend-config=backend.hcl       # Remote State: Storage Account / GCS / S3
tofu plan -var environment=staging -var …   # siehe variables.tf
tofu apply
tofu output                                  # Werte in deploy/k8s/overlays/<plattform> eintragen
```

## On-Prem

Kein Tofu nötig. Einen Kubernetes-Cluster bereitstellen (z. B. k3s auf 3 Servern), dann weiter mit
[`deploy/README.md`](../deploy/README.md). Backups von CloudNativePG auf ein externes S3-Ziel einrichten
(siehe `deploy/k8s/components/cloudnative-pg/cluster.yaml`).

## Status

Die Stacks sind mit `tofu fmt` geprüft. `tofu validate` läuft in der CI (Provider-Download nötig).
Vor dem ersten produktiven `apply` je Plattform einmal gegen ein leeres Testkonto ausrollen.

Offene Befunde des Trivy-Konfigurationsscans (Job `trivy-config`, vorerst nur Warnung) – vor dem ersten `apply` klären:

- **Azure:** AKS ohne eingeschränkte API-Server-IP-Bereiche; Key Vault ohne Netzwerk-ACL.
- **GCP:** GKE ohne Master Authorized Networks; Cloud SQL erzwingt kein TLS.
- **AWS:** EKS-API öffentlich erreichbar (0.0.0.0/0); S3 ohne kundenverwalteten Schlüssel; Node-Egress unbeschränkt.
