# ADR-0008: Microservices around the Vendure commerce core

- Status: accepted
- Date: 2026-12-15
- Supersedes: ADR-0001 (modular monolith) in the part "own business logic as Vendure plugins in the same deployment"

## Context

ADR-0001 chose a modular monolith: Vendure 3 as commerce core, all own business logic as Vendure
plugins in one deployment with one database. The owner now wants a microservice architecture:
business areas that change at their own pace (inventory, point of sale, notifications) are to be
built, tested, deployed and scaled independently of the commerce core, on every target platform
(AWS, Azure, GCP, OpenShift, Docker Compose).

Constraints that stay:

- Vendure remains the commerce core (catalogue, channels, cart, checkout, orders, customers,
  payments, admin dashboard). Rebuilding these is out of scope.
- Cloud neutrality (ADR-0006): only PostgreSQL, S3 API, SMTP, OTLP, OIDC and now NATS.
- Money in Rappen as integers (ADR-0004), shared through `@zero7/shared`.
- Schema changes only through migrations (ADR-0003), now per service.
- The cash journal is append-only.

## Decision

### Services

| Service           | Responsibility                                                                                                                                                                                                  | Owns (source of truth)                                                                                                   | Tech               |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| `commerce`        | Vendure server: catalogue, product capture (scan, drafts, release), cart, checkout, orders, customers, payments, admin API                                                                                      | products, variants, prices, GTINs, orders, customers; the **saleable** stock per location that Vendure allocates against | Vendure 3 / NestJS |
| `commerce-worker` | Vendure job queue (search index, account e-mails, imports)                                                                                                                                                      | - (uses the `commerce` database)                                                                                         | Vendure worker     |
| `inventory`       | goods receipts, transfers shop <-> store room, stocktakes, stock corrections with reason, purchase prices, suppliers, moving-average valuation, reorder and refill lists, clarification list for negative stock | stock **movements** and valuation; it computes the stock per location and pushes it to `commerce`                        | NestJS             |
| `pos`             | cash register sessions, receipts, cash journal (append-only), daily closing                                                                                                                                     | sessions, receipts, journal                                                                                              | NestJS             |
| `notification`    | e-mails from events: order confirmation, reorder notice, later click & collect ready (account mails stay in `commerce`, see below)                                                                              | delivery log only                                                                                                        | NestJS             |
| `shop`            | web shop and website (DE/EN/FR/IT)                                                                                                                                                                              | -                                                                                                                        | Next.js            |
| `pos-app`         | till and stock app for tablets (PWA)                                                                                                                                                                            | - (offline queue in the browser)                                                                                         | React / Vite       |

### Data

- One logical PostgreSQL database and one database user per service (`commerce`, `inventory`,
  `pos`, `notification`). No service reads another service's tables. One PostgreSQL server or
  cluster serves all of them (cost); a service can move to its own server without code changes.
- Each service has its own migrations and runs them as its own job before rollout.

### Communication

- **Synchronous:** clients reach services only through the ingress / route / reverse proxy
  (path-based: `/shop-api`, `/admin-api` -> `commerce`; `/inventory` -> `inventory`; `/pos` -> `pos`).
  Service-to-service calls are the exception (e.g. `inventory` reading a variant by GTIN from the
  `commerce` admin API with its own service account).
- **Asynchronous:** domain events on **NATS JetStream** (Apache-2.0, CNCF), one stream per
  producing service, durable consumers per subscriber, at-least-once delivery.
- **Outbox:** a service writes its events into an `outbox` table in the same transaction as the
  state change; a relay publishes them to NATS and marks them sent. Consumers are idempotent
  (event id stored in an `inbox` table), so redelivery is harmless.
- **Contracts:** event names `<service>.<entity>.<verb>` (e.g. `commerce.order.placed`), payloads
  as versioned JSON schemas (zod) in `packages/contracts`, shared by producer and consumers.

### Main flows

| Trigger                            | Events                            | Effect                                                                                     |
| ---------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------ |
| Online order placed                | `commerce.order.placed`           | `inventory` books a sale movement; `notification` sends the confirmation                   |
| Items added to a placed order      | `commerce.order.modified`         | `inventory` books a sale movement for the added units                                      |
| Order cancelled / returned         | `commerce.order.cancelled`        | `inventory` books the reversal                                                             |
| Sale at the till                   | `pos.receipt.completed`           | `inventory` books the sale; `commerce` is updated through `inventory.stock.changed`        |
| Goods receipt, transfer, stocktake | `inventory.stock.changed`         | `commerce` adapter sets the saleable stock per location in Vendure                         |
| Stock below minimum                | `inventory.reorder.required`      | `notification` adds it to the reorder e-mail                                               |
| Staff sign-out, role change        | `commerce.staff.changed`          | `inventory` and `pos` drop their cached staff sessions (every replica, plain subscription) |
| Click & collect ready (planned)    | `commerce.order.ready-for-pickup` | `notification` informs the customer; contract added with the click & collect phase         |

### Cross-cutting

- Authentication: staff through Vendure (admin sessions / OIDC); `inventory` and `pos` validate the
  same identity and check permissions server-side. Service accounts per service.
- Health (`/health/live`, `/health/ready`), OpenTelemetry traces and logs over OTLP, trace context
  propagated through NATS headers.
- Every service is a container image built and scanned in CI and deployed with `zero7ctl` to all
  targets.

## Consequences

- Positive: services deploy and scale independently; a fault in notifications or stock booking
  does not stop checkout; clear ownership of data.
- Negative: more moving parts (NATS, four databases, more deployments), eventual consistency
  between stock movements and the saleable stock in Vendure (seconds), more integration tests.
- Mitigation: outbox + idempotent consumers, reconciliation job in `inventory` that compares its
  stock with Vendure nightly and reports differences, end-to-end tests in CI with NATS and
  PostgreSQL as services.

## Migration path

1. Platform: NATS in every target (Compose, Kubernetes overlays, OpenShift), `packages/contracts`,
   outbox/inbox library in `packages/messaging`, `commerce` publishes order events.
2. `inventory`: move goods receipt, transfer, stocktake, valuation and suppliers out of the
   `zero7-inventory` plugin; product capture and GTIN lookup stay in `commerce`.
3. `notification`: order confirmations and reorder notices from events; the account mails stay
   in `commerce` (see below).
4. `pos`: sessions, receipts and journal as a service; the PWA talks to it.

## Notes

- **Account mails stay in `commerce` (2026-12-15).** E-mail verification, password reset and address
  change carry one-time tokens. Sent through the event bus, the tokens would be stored in the
  `COMMERCE` stream for its whole retention (30 days). The commerce worker sends them directly (own
  plugin since ADR-0011);
  `notification` handles the business mails, which carry no secrets.
- **No addresses on the bus.** `commerce.order.placed` carries the line names, prices, shipping and
  total for the confirmation, but no postal address.

## Alternatives

- Keep the modular monolith (ADR-0001): least operational effort; rejected by the owner.
- Full microservices without Vendure (own catalogue, orders, payments): months of work, no benefit
  for one store.
- Kafka or RabbitMQ instead of NATS: heavier to operate; Redis Streams: no per-consumer
  durability guarantees comparable to JetStream.
