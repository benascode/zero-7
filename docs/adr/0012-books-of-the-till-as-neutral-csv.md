# ADR-0012: Books of the till as product-neutral CSV

- Status: accepted; supersedes [ADR-0010](0010-books-of-the-till-in-bexio.md)
- Date: 2026-12-24

## Context

ADR-0010 sent the closings of the till to bexio through its API. That ties the till to one
bookkeeping product: a store with Banana, Abacus, Run my Accounts or a fiduciary with its own
software got only the CSV, and the bexio part (token, queue, retries, tax codes of bexio) had to be
run and kept up to date for one product. The store wants the till to stay independent of the
bookkeeping software.

## Decision

- **zero-7 exports, the bookkeeping software imports.** The pos service only offers the entries
  as a documented, product-neutral CSV file
  ([`docs/operations/bookkeeping-export.md`](../operations/bookkeeping-export.md)). Importing it is
  a step of the bookkeeping software (its own CSV import, an import app or the fiduciary) and is
  described there, not built into zero-7.
- **Entries stay as in ADR-0010.** One compound entry per closed session (cash including the
  counted difference, card, TWINT against revenue per VAT rate, rounding and cash difference), a
  correcting entry for a refund that Stripe reports failed after it had succeeded. A session
  whose refund still waits for Stripe's answer is not exported yet. VAT is given as the rate, so
  each product maps it to its own tax code on import.
- **Period.** Store management downloads the entries of one day or of a period from one day to
  another (at most 366 days, e.g. a month or a business year for the fiduciary).
- **bexio API removed.** The token, the queue `bexio_export` (dropped by the migration
  `0007-drop-bexio-export`) and the background sending are gone.

## Consequences

- No credentials of a bookkeeping product in zero-7, no outgoing connection to it, nothing that
  waits or retries.
- Importing is a manual step per period. bexio itself has no free file import of manual entries:
  with bexio, a marketplace import app or typing in the daily totals is needed.
- Installations that had a bexio token: revoke it in bexio and delete `BEXIO_TOKEN` and
  `BEXIO_TAX_CODES` from `docker-compose/.env` or the Kubernetes secret `zero7-bexio`; zero-7
  no longer reads them.
- The references (`zero7 <session id>`, `zero7 refund <receipt id>`) let the bookkeeping software
  or the fiduciary find entries that were imported twice.
