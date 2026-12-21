# Contributing – conventions for this repository

Context: commerce platform for zero-7, a children's store in Zurich. One developer. Architecture decisions in
`docs/adr/`, specifications in `docs/spec/`, operations in `docs/operations/`.

## Commands

- `pnpm install` · `pnpm dev` · `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm build` · `pnpm format`
- Local infrastructure: `pnpm infra:up`, then `pnpm db:populate` and `pnpm db:migrate`
- Go tool (`go/`): `go vet ./... && go test -race ./...`, golangci-lint for linux and windows
- Before every commit: `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test`

## Rules

- **Money always in Rappen** as integers (`@zero7/shared` → `rappen()`, `parseChf()`); never floats. Rounding to
  5 Rappen only for cash payments.
- **Prices include VAT** (8.1 % / 2.6 % / 0 %).
- **No card data** stored, logged or passed on. Payments only through the provider's hosted fields/terminals.
- **No secrets** in code, `.env.example`, tests or logs. Production: the platform's vault through External Secrets
  or the private compose settings file.
- **Check permissions on the server** (Vendure `@Allow(Permission…)`, service-kit staff guard), never only in the
  front end.
- **Schema changes only through migrations** (ADR-0003), never `synchronize: true`.
- **Services (ADR-0008):** one database per service, events only through outbox/inbox over NATS JetStream with
  versioned contracts in `packages/contracts`.
- **Stay cloud-neutral (ADR-0006):** no cloud SDKs or services directly in the apps. Only PostgreSQL, S3 API, SMTP,
  OTLP, OIDC. Platform specifics belong in `kubernetes/overlays/`, `docker-compose/` or `tofu/`.
- **Environment variables** only through the zod-validated settings (`apps/api/src/env.ts`, service-kit), not
  `process.env` directly.
- **Shop texts** through `next-intl`; add new keys to all four `messages/*.json`.
- **Cash and stock journals are append-only:** never UPDATE/DELETE.
- New dependencies only with a reason; prefer MIT/Apache. No AGPL/GPL libraries in own code. No Dependabot or
  Renovate: versions are pinned and updated by hand.
- No shell or Python scripts in the repo; helpers are Go commands in `zero7ctl`.
- Language: English for code, comments, commits, docs and test titles. User-facing text stays as is: the shop in
  DE/EN/FR/IT, the till and its business error messages in Swiss German ("ss" instead of "ß").

## Layout

- `apps/api` – Vendure commerce core; plugins in `src/plugins/<name>/`
- `apps/inventory`, `apps/pos`, `apps/notification` – NestJS services (ADR-0008)
- `apps/shop` – Next.js shop; pages in `src/app/[locale]/`, CSP and language routing in `src/proxy.ts`
- `apps/pos-app` – till and stock PWA; scanner logic in `scanner.ts`
- `packages/` – `shared` (money, VAT, GTIN), `contracts`, `messaging`, `service-kit`
- `go/` – `zero7ctl` (deploy, compose autoscale, load test, stock import/export, secrets)
- `dockerfiles/`, `docker-compose/` – images and the single-host deployment
- `kubernetes/` – Kustomize: `base/`, `components/`, `overlays/{onprem,openshift,azure,gcp,aws}`
- `tofu/{azure,gcp,aws}` – OpenTofu (encrypted state)
- `ci/`, `lint/` – CI and linter configuration
