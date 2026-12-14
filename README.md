<p align="center">
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node.js-%3E%3D22.12-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 22.12 or later"></a>
  <a href="https://pnpm.io/"><img src="https://img.shields.io/badge/pnpm-10.28.0-F69220?logo=pnpm&logoColor=white" alt="pnpm 10.28.0"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/typescript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript 5.9"></a>
  <a href="https://turborepo.com/"><img src="https://img.shields.io/badge/turborepo-2.11-EF4444?logo=turborepo&logoColor=white" alt="Turborepo 2.11"></a>
</p>

<p align="center">
  <a href="https://vendure.io/"><img src="https://img.shields.io/badge/vendure-3.8-17C1FF" alt="Vendure 3.8"></a>
  <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/next.js-16-000000?logo=nextdotjs&logoColor=white" alt="Next.js 16"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/react-19-61DAFB?logo=react&logoColor=black" alt="React 19"></a>
  <a href="https://vite.dev/"><img src="https://img.shields.io/badge/vite-PWA-646CFF?logo=vite&logoColor=white" alt="Vite"></a>
  <a href="https://tailwindcss.com/"><img src="https://img.shields.io/badge/tailwind%20css-styling-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS"></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/postgresql-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL 16"></a>
  <a href="https://kubernetes.io/"><img src="https://img.shields.io/badge/kubernetes-Kustomize-326CE5?logo=kubernetes&logoColor=white" alt="Kubernetes Kustomize"></a>
  <a href="https://opentofu.org/"><img src="https://img.shields.io/badge/opentofu-Azure%20%7C%20GCP%20%7C%20AWS-FFDA18?logo=opentofu&logoColor=black" alt="OpenTofu"></a>
</p>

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
