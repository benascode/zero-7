# Sicherheit

## Schwachstellen melden

Bitte nicht als öffentliches Issue. Stattdessen als vertrauliches Issue in GitLab („This issue is confidential“)
oder direkt an den verantwortlichen Entwickler. Wir bestätigen innerhalb von 3 Arbeitstagen.

## Grundsätze

| Bereich     | Umsetzung                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zahlungen   | PCI DSS SAQ A: keine Kartendaten im System, nur gehostete Felder und zertifizierte Terminals                                                                            |
| Datenschutz | revDSG; nur Schweizer Regionen (Azure CH North, GCP europe-west6, AWS eu-central-2) oder eigenes RZ; Telemetrie von Vendure/Next aus                                    |
| Secrets     | Tresor der Plattform (Key Vault, Secret Manager, Secrets Manager, Vault) via External Secrets Operator; Workload Identity statt Schlüssel; OpenTofu-State verschlüsselt |
| Netzwerk    | Datenbank ohne öffentlichen Zugang; TLS mit Zertifikatsprüfung; NetworkPolicies (Default Deny); Rate Limiting im Ingress                                                |
| Kubernetes  | Pod Security Standard „restricted“, Read-only-Dateisystem, keine Capabilities, eigene ServiceAccounts                                                                   |
| Anwendung   | zod-validierte Konfiguration; strikte CSP mit Nonce im Shop; Security-Header auf allen Apps                                                                             |
| API         | Introspection und Playground ausserhalb der Entwicklung aus; RBAC serverseitig                                                                                          |
| Lieferkette | Lockfile, `minimumReleaseAge` 3 Tage, erlaubte Install-Skripte, Renovate, Audit, Trivy, GitLab SAST und Secret Detection                                                |
| Container   | Laufen nicht als root; Trivy-Prüfung, SBOM, Provenance                                                                                                                  |

## Bekannte Ausnahmen

- `pnpm.overrides` in `package.json` hebt `nodemailer`, `@graphql-tools/utils` und `graphql-scalars` über die von
  Vendure 3.8 vorgegebenen Versionen, um bekannte Schwachstellen (hoch) zu schliessen. Bei jedem Vendure-Update prüfen,
  ob die Overrides noch nötig sind, und den SMTP-Versand in Staging testen.
- Images sind noch nicht signiert und der Deploy prüft keine Signatur. Sigstore/cosign (keyless) schreibt den
  Projektpfad in ein öffentliches Transparenzlog; für das private Repository ist das noch zu entscheiden.
- Der Trivy-Konfigurationsscan (`trivy-config`) warnt nur; offene Befunde siehe `infra/README.md`.
- Eine vorgelagerte WAF mit OWASP-Regelsatz (Cloudflare, Cloud Armor, AWS WAF, Front Door Premium) ist optional und
  pro Plattform zu entscheiden (ADR-0006).
