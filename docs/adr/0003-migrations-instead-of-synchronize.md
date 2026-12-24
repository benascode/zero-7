# ADR-0003: Schema changes through migrations only

- Status: accepted
- Date: 2026-11-09

## Decision

`synchronize` is off everywhere. Every change to entities or custom fields creates a versioned migration
(`pnpm migration:generate`). Pending migrations run in a separate migration job before every rollout (Kubernetes
job, compose service `migrate`); the app containers start with `RUN_MIGRATIONS_ON_START=false`, so several replicas
never migrate at the same time. The services of ADR-0008 follow the same rule with their own migrations.

## Rationale

Traceable, reviewable, no accidental data loss in production. CI checks on every push that all migrations run on
an empty database.
