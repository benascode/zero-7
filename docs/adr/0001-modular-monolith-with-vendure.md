# ADR-0001: Modular monolith with Vendure

- Status: accepted; superseded in part by [ADR-0008](0008-microservices.md)
- Date: 2026-11-09

## Context

One developer builds and runs inventory, till, online shop and website for one store. Constraint: free open
source only.

## Decision

Vendure 3 (MIT, NestJS, TypeScript) as the commerce core. Own business logic as Vendure plugins in the same
deployment (modular monolith). Shop (Next.js) and till (React PWA) are separate front ends over GraphQL.

> **Update 2026-12-15:** ADR-0008 replaces the part "own business logic as Vendure plugins in the same
> deployment". Vendure stays the commerce core; inventory, point of sale and notifications run as separate
> services.

## Rationale

- Vendure brings variants, stock locations, channels, promotions, RBAC and an admin dashboard.
- One deployment instead of microservices: less operations, simpler transactions, fits the team size.
- TypeScript throughout: shared types, one toolbox.

## Alternatives

Medusa v2 (similarly suitable, point-of-sale features less mature), Saleor (Python), building it ourselves
(too much effort).
