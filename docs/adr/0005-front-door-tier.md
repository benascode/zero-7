# ADR-0005: Front Door Standard instead of Premium (provisional)

- Status: superseded by [ADR-0006](0006-portability-with-kubernetes.md)
- Date: 2026-11-09

## Context

The specification asks for a WAF with an OWASP rule set in front of the shop. In Azure Front Door the managed rule
sets (Default Rule Set / Bot Manager) are part of the Premium tier only, which costs several times the Standard
tier.

## Decision (provisional)

Front Door **Standard** with own WAF rules (rate limiting globally and for sign-in). The application also protects
itself (CSP, input validation, server-side RBAC, no card data).

## Open question to zero-7

Enable Premium before go-live? Switch: set the Front Door `sku` to `Premium_AzureFrontDoor` and add `managedRules`.
Check current prices with the Azure pricing calculator.
