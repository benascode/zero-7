# CLAUDE.md – Konventionen für dieses Repository

Kontext: Commerce-Plattform für zero-7 (Kinderfachgeschäft Zürich). Ein Entwickler, KI-unterstützt.
Spezifikation und Roadmap liegen beim Entwickler; Architekturentscheide in `docs/adr/`.

## Befehle

- `pnpm install` · `pnpm dev` · `pnpm lint` · `pnpm typecheck` · `pnpm test` · `pnpm build`
- Lokale Infrastruktur: `pnpm infra:up`, danach `pnpm db:populate`
- Vor jedem Commit: `pnpm lint && pnpm typecheck && pnpm test`

## Regeln

- **Geld immer in Rappen** als Ganzzahl (`@zero7/shared` → `rappen()`, `parseChf()`); nie Floats. 5-Rappen-Rundung nur bei Barzahlung.
- **Preise sind inkl. MWST** (8.1 % / 2.6 % / 0 %).
- **Keine Kartendaten** speichern, loggen oder durchreichen. Zahlungen nur über gehostete Felder/Terminals des Providers.
- **Keine Secrets** im Code, in `.env.example`, Tests oder Logs. Produktion: Tresor der Plattform über External Secrets.
- **Berechtigungen serverseitig** prüfen (Vendure `@Allow(Permission…)`), nie nur im Frontend.
- **Schemaänderungen nur per Migration** (`pnpm migration:generate`), nie `synchronize: true`.
- **Cloud-neutral bleiben (ADR-0006):** keine Cloud-SDKs oder -Dienste direkt in der App. Nur PostgreSQL, S3-API,
  SMTP, OTLP, OIDC. Plattformspezifisches gehört in `deploy/k8s/overlays/` oder `infra/tofu/`.
- **Umgebungsvariablen** nur über `apps/api/src/env.ts` (zod-validiert), nicht direkt `process.env`.
- **Texte im Shop** über `next-intl`; neue Schlüssel in allen vier `messages/*.json` ergänzen.
- **Kassenjournal ist append-only** (sobald implementiert): nie UPDATE/DELETE.
- Neue Abhängigkeiten nur mit Begründung; bevorzugt MIT/Apache. Keine AGPL/GPL-Bibliotheken im eigenen Code.
- Sprache in Code-Kommentaren, Commits und UI: Deutsch (Schweiz, „ss“ statt „ß“). Bezeichner im Code: Englisch.

## Struktur

- `apps/api/src/plugins/<name>/` – fachliche Vendure-Plugins (Kasse, Click & Collect, CMS …)
- `apps/shop/src/app/[locale]/` – Seiten · `src/components/` – UI · `src/proxy.ts` – CSP + Sprach-Routing
- `apps/pos/src/` – Kasse; Scanner-Logik in `scanner.ts` (getestet)
- `deploy/k8s/` – Kustomize: `base/`, `components/`, `overlays/{onprem,azure,gcp,aws}`
- `infra/tofu/{azure,gcp,aws}` – OpenTofu (State verschlüsselt)
