# ADR-0010: Books of the till in bexio

- Status: superseded by [ADR-0012](0012-books-of-the-till-as-neutral-csv.md)
- Date: 2026-12-22

## Context

The store keeps its books in bexio. Until now the daily closings of the till (Z report) were
typed in by hand. bexio has no import of its own for bookings from a file: only paid
marketplace apps (such as Importly or Accrio) read CSV or Excel, while the bexio API creates
manual entries directly and costs nothing extra.

## Decision

- **One compound entry per closed session.** Debit cash (including the counted difference), card
  and TWINT; credit revenue per VAT rate with bexio's sales tax of that rate, cash rounding and
  the cash difference. Sums below zero (more refunded than sold) change side. The entry must
  balance or it is not written. VAT counts as on each receipt: only receipts of a seller
  registered for VAT then (UID with MWST in the receipt's seller snapshot) carry tax codes.
  Accounts are settings (`BOOKKEEPING_ACCOUNT_*`, defaults from the Swiss SME chart).
- **Refunds through Stripe** count with Stripe's first final answer: paid back out of the
  card/TWINT clearing, or, when refused, owed to the customer (`BOOKKEEPING_ACCOUNT_REFUNDS_DUE`).
  A session waits while one of its refunds has no answer yet. A refund that Stripe reports
  failed after it had succeeded (possible for weeks) gets a correcting entry of its own on that
  day (clearing against refunds due, reference `zero7 refund <receipt id>`).
- **VAT codes.** The bexio sales tax of each rate is the only active one of that rate, or the code
  configured in `BEXIO_TAX_CODES` where several share a rate (0 %: exempt, export, abroad); an
  ambiguous rate is refused, not guessed.
- **bexio API.** With `BEXIO_TOKEN` (a Personal Access Token or OAuth access token) closing a
  session queues it in `bexio_export` in the same transaction; the pos service sends it once a
  minute in the background (`POST /3.0/accounting/manual_entries`, type
  `manual_compound_entry`, reference `zero7 <session id>`). Account numbers and VAT rates are
  resolved to bexio ids on each send (`/2.0/accounts`, `/3.0/taxes`). bexio has no idempotency
  keys: an entry is marked "sending" before the call, and one whose answer was lost is looked up
  by its reference before it is sent again; while bexio cannot be asked it stays "sending".
  Client errors (unknown account, closed period) mark it refused; store management sends it
  again under "Kassen" once fixed. Rate limits and server errors wait for the next run.
- **CSV.** The same entries per day as CSV (semicolon, UTF-8 with BOM, one row per line with the
  account in "Soll" or "Haben" and the VAT rate) for checking, for the marketplace apps or for
  bookkeeping software other than bexio.

## Consequences

- VAT is computed by bexio on the daily total per rate, as usual for till closings; it can differ
  from the sum of the receipts' VAT by a few Rappen.
- Amounts are sent gross with the tax code, as entries are booked in bexio's own form. This is
  to be confirmed with a bexio test account before going live, as are the default accounts with
  the store's fiduciary.
- Personal Access Tokens expire after 60 days and are meant for personal use; for lasting
  operation an OAuth app of the store is the better source of the token.
- Only sessions closed while the token is set are queued; earlier ones are sent by hand from
  store management.
