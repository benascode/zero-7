# ADR-0009: Card and TWINT at the till through Stripe

- Status: accepted
- Date: 2026-12-22

## Context

Until now the till booked card and TWINT as paid: the cashier took the payment on a separate
terminal and pressed the button. Nothing checked that the money arrived, and refunds of card and
TWINT payments were done by hand on the terminal. The shop already pays through Stripe (own
handler on the MIT `stripe` SDK). The owner wants Stripe at the till too, and a demo that costs
nothing.

## Decision

- **Stripe Terminal, server-driven.** Each register gets a Stripe Terminal reader. The pos
  service creates the PaymentIntent for the amount it computes and sends it to the register's
  reader; the till only shows the state. No Terminal SDK runs in the browser, no card data
  passes through zero-7.
- **TWINT by QR code.** The pos service creates and confirms a TWINT PaymentIntent; the till shows
  Stripe's payment page as QR code, the customer opens it with the phone camera and pays in TWINT.
  TWINT returns to the till's own page `paid.html`, which drops the client secret from the address.
- **The pos service books the receipt.** When a payment starts, the sale is priced and stored
  (`card_payment.sale`). Once Stripe reports the intent as succeeded for exactly this receipt id,
  amount and currency, with the money received and not refunded (`verifyIntent`), the pos service
  books the receipt from that snapshot, once. A price change, a lost answer or a reload cannot
  lose a paid sale; the device's receipt id keys the payment (and Stripe's idempotency key), so
  sending again returns the running payment, never a second charge. Closing a session settles
  its running payments first (paid ones booked, the others cancelled, also those of a lost device);
  one receipt id serves one use only (sale, payment or counter-receipt, under one lock per id).
- **Card receipts.** A reader payment stores brand, last digits and the EMV application name, AID
  and account type from Stripe's charge; the printed and mailed receipt shows them.
- **Reader actions belong to one payment.** Cancel and test cards act only if the reader works on
  this payment's intent; a reader that times out keeps the payment open and the till can send it
  again. Tipping on the reader is off (the receipt has no tips).
- **Refunds through Stripe.** Storno and returns of such sales book the counter-receipt together
  with a refund reservation (`card_refund`), so the units count as returned before money moves;
  then Stripe pays it back. A retry first looks for the refund at Stripe by its metadata (also after
  Stripe's 24-hour idempotency window) and creates it only if none exists. Zero amounts send no
  refund. A refund Stripe refuses is reported to the cashier and stays visible in `card_refund`.
- **Test mode for the demo.** With test keys (`sk_test_`) the register gets a simulated reader
  and the till offers test cards (approved, declined); TWINT opens Stripe's test page. No hardware
  and no fees.
- **Without Stripe nothing changes.** No `STRIPE_SECRET_KEY`: card and TWINT are booked as paid on
  an external terminal, as before.

## Consequences

- The pos service needs outbound HTTPS to Stripe (Compose network `egress`).
- Polling instead of webhooks: the till asks every 1.5 s while a payment runs; no public webhook
  endpoint for the pos service. A refund Stripe reports as pending is refreshed on the next request
  for that counter-receipt; its final state is in the Stripe dashboard.
- Real readers need a Stripe Terminal location (`STRIPE_TERMINAL_LOCATION`) and the registration
  code from the reader's screen.
- Card and TWINT payments of a sale booked before Stripe was configured cannot be refunded through
  Stripe; they stay manual (no payment reference on the receipt).
- A sale with nothing to pay (fully discounted) is booked at once, without Stripe.
- **Reader actions** (send, cancel, test card) run one at a time per reader across all pos
  replicas, under a transaction lock in the shared database: checking whose action the reader
  runs and acting on it cannot interleave with the next payment. The lock is tried, not waited
  for (a waiting request would hold a database connection); after 5 seconds the till hears
  that the reader is busy.
- **Background settling.** Once a minute (one replica at a time) the pos service books or cancels
  payments no till asks about any more (cancelled after 30 minutes), sends or asks about pending
  refunds, and checks refunds that succeeded again every 6 hours for 35 days: Stripe may report
  them failed up to 30 days later; the counter-receipt then shows the refund as refused and the
  books get a correcting entry (ADR-0010). Only Stripe's answer for the stored refund itself turns
  a succeeded refund into a failed one, never a failed lookup.
