# ADR-0002: Azure Container Apps in Switzerland North

- Status: ersetzt durch ADR-0006
- Datum: 2026-11-09

## Entscheid

Alle Dienste laufen als Azure Container Apps (Consumption) im VNet, Region Switzerland North.
PostgreSQL Flexible Server ohne öffentlichen Zugang. Infrastruktur ausschliesslich als Bicep (`infra/`).

## Begründung

Kein Kubernetes-Betrieb nötig, automatische Skalierung, Revisionen mit schnellem Rollback, Managed Identity für
Registry und Key Vault. Daten bleiben in der Schweiz (revDSG).

## Konsequenzen

- Key Vault und Container Registry werden einmalig per `infra/bootstrap.sh` angelegt, weil Secrets und Images vor dem
  ersten Deployment existieren müssen.
- Produktbilder liegen auf einer Azure-Files-Freigabe, die in API und Worker eingehängt ist (Vendure AssetServerPlugin
  mit lokalem Speicher). Ein Wechsel auf Blob Storage mit eigener `AssetStorageStrategy` ist möglich, sobald nötig.
