# ADR-0004: Amounts of money as integers in Rappen

- Status: accepted
- Date: 2026-11-09

## Decision

All amounts are integers in Rappen (as inside Vendure). Conversion, formatting, VAT and rounding to 5 Rappen live
in `@zero7/shared` and are tested. Prices include VAT.

## Rationale

Floating point numbers cause rounding errors (0.1 + 0.2). Cash rounding to 5 Rappen applies only to cash payments
at the till, never to receipt lines or card payments.
