# ADR-0002: Azure Container Apps in Switzerland North

- Status: superseded by [ADR-0006](0006-portability-with-kubernetes.md)
- Date: 2026-11-09

## Decision

All services run as Azure Container Apps (consumption) in a VNet, region Switzerland North. PostgreSQL Flexible
Server without public access. Infrastructure only as Bicep (`infra/`).

## Rationale

No Kubernetes operations needed, automatic scaling, revisions with fast rollback, managed identity for registry and
Key Vault. Data stays in Switzerland (revFADP).

## Consequences

- Key Vault and container registry are created once by a bootstrap step, because secrets and images must exist
  before the first deployment.
- Product images live on an Azure Files share mounted into API and worker (Vendure AssetServerPlugin with local
  storage). A switch to Blob Storage with an own `AssetStorageStrategy` is possible when needed.
