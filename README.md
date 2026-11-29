# zero-7 Plattform

Lager, Ladenkasse, Onlineshop mit Click & Collect und Website für **zero-7**, das Kinderfachgeschäft an der Uraniastrasse 35 in Zürich.
Basis ist kostenloses Open Source. Die Plattform ist **cloud-neutral**: dieselben Images und Manifeste laufen auf
Azure, Google Cloud, AWS oder im eigenen Rechenzentrum (Kubernetes, siehe [ADR-0006](docs/adr/0006-portabilitaet-kubernetes.md)).

| App / Paket       | Zweck                                       | Technik                         | Port lokal |
| ----------------- | ------------------------------------------- | ------------------------------- | ---------- |
| `apps/api`        | Commerce-Backend, Admin-Dashboard, Worker   | Vendure 3 (NestJS), PostgreSQL  | 3000       |
| `apps/shop`       | Onlineshop und Website (DE/EN/FR/IT)        | Next.js 16, next-intl, Tailwind | 3001       |
| `apps/pos`        | Ladenkasse und Lager-App für Tablets        | React, Vite, PWA, Tailwind      | 3002       |
| `packages/shared` | Geld in Rappen, MWST CH, Sprachen           | TypeScript                      | –          |
| `deploy/k8s`      | Kubernetes-Manifeste, Overlays je Plattform | Kustomize                       | –          |
| `infra/tofu`      | Cluster, DB, Speicher, Tresor je Cloud      | OpenTofu                        | –          |

## Schnellstart

Voraussetzungen: Node 22, pnpm 10, Docker.

```bash
pnpm install
pnpm infra:up                               # PostgreSQL, Redis, S3 (SeaweedFS), Mailpit
cp apps/api/.env.example apps/api/.env
cp apps/shop/.env.example apps/shop/.env.local
pnpm db:populate                            # Migrationen + Grunddaten (CHF, MWST, Rollen, Lagerorte)
pnpm dev                                    # alle Apps
```

- Dashboard: <http://localhost:3000/dashboard> (Login aus `apps/api/.env`)
- Shop: <http://localhost:3001>
- Kasse und Lager: <http://localhost:3002> (Anmeldung mit einem Benutzer der API, lokal z. B. dem Superadmin aus
  `apps/api/.env`; die API muss laufen). Kasse: Demo-Katalog. Lager: Strichcode suchen und Artikel kurz erfassen
- E-Mails: <http://localhost:8025>

## Qualität

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

Jeder Push durchläuft in GitLab CI (`.gitlab-ci.yml`): Format, Lint, Typecheck, Tests, Build, Migration gegen leere DB,
Kustomize-Overlays gegen Kubernetes-Schemas, `tofu validate`, `pnpm audit`, Trivy sowie GitLab SAST und Secret Detection.

### Abhängigkeits-Updates (Renovate)

Renovate läuft als geplanter Job in GitLab CI und öffnet Merge Requests (Konfiguration: `renovate.json`).
Neue Versionen werden wie bei pnpm erst nach 3 Tagen vorgeschlagen. Einmalig in GitLab einrichten:

1. Zugriffstoken mit den Scopes `api` und `write_repository` erstellen (Rolle mindestens Developer).
2. _Settings → CI/CD → Variables_: `RENOVATE_TOKEN` mit dem Token anlegen, **maskiert und „protected“**, damit
   nur Pipelines auf geschützten Branches (`main`) das Token sehen.
3. _Build → Pipeline schedules_: Zeitplan auf `main`, z. B. montags 04:00 (`0 4 * * 1`, Zeitzone Zürich).
   Renovate erstellt Updates nur montags vor 6 Uhr; ein späterer Zeitplan bleibt wirkungslos.

## Datenbank-Migrationen

Schemaänderungen nur über Migrationen, nie `synchronize`:

```bash
cd apps/api
pnpm migration:generate <name>   # nach Änderungen an Entitäten oder Custom Fields
pnpm migration:run
```

## Deployment

- Images: nach jedem grünen Push auf `main` in die GitLab Container Registry, mit SBOM und Provenance;
  anschliessend Trivy-Prüfung der Images.
- Infrastruktur je Plattform: [`infra/README.md`](infra/README.md)
- Rollout auf Kubernetes (GitOps oder `deploy.sh`): [`deploy/README.md`](deploy/README.md)

## Dokumentation

- Architekturentscheide: [`docs/adr/`](docs/adr)
- Sicherheit: [`SECURITY.md`](SECURITY.md)
- Konventionen für KI-Assistenten: [`CLAUDE.md`](CLAUDE.md)

## Stand

Phase 1 „Fundament“ (Woche 1–2): Gerüst, lauffähiges Backend mit Grunddaten, Shop-Startseite in vier Sprachen,
Kassen-Prototyp mit Scanner, CI/CD und cloud-neutraler Betrieb (Kubernetes, OpenTofu für Azure/GCP/AWS, On-Prem). Nächste Phase: Artikel & Lager (Scan-Erfassung, Bestand, Inventur).
