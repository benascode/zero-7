# Further requirements (later phases)

Requirements that do not belong to phase 2 "products & stock". They are collected here and worked out into their own
specification when the respective phase starts.

## Guideline: Apple Store concept

- Recorded: 2026-11-13
- The store basically works like an Apple Store: staff are with the customers with mobile devices, advise, capture
  and take payment where the conversation happens. There is no queue at a till counter; the central till is the
  exception for cash.
- Advice by appointment is part of it (A1), as is taking payment anywhere in the store (A2).

The guideline applies to all phases: every staff function must work well on a phone in the hand, not only on a
tablet or PC.

Still to clarify:

1. Reception: are customers with an appointment greeted on arrival and assigned to a person (check-in)?
2. Should staff see customer data and earlier purchases on the device to advise?
3. Receipt by e-mail instead of paper by default?

## A1 – Book advice appointments online (shop & website phase)

- Recorded: 2026-11-13
- Customers can book an advice appointment in the store on the website.

Still to clarify:

1. Topics and duration (e.g. prams, car seats, first equipment).
2. Availability: fixed slots within opening hours or calendars of single staff members?
3. How many appointments can run at the same time.
4. Confirmation, reminder, cancellation and rescheduling (e-mail; with or without a customer account).
5. Who sees and manages appointments in the store (dashboard, till).
6. Free of charge or with a fee or deposit.

## A2 – Take payment anywhere in the store, cash only at the central till (point-of-sale phase)

- Recorded: 2026-11-13
- Sales staff can take payment anywhere in the store (mobile device).
- Exception: cash payment is possible only at the central till.

Consequences for the implementation:

- The till must be fully usable on phone and tablet, not only at the fixed till.
- Every device is registered as a register. Only the central register offers "cash" and keeps the cash drawer; the
  rounding to 5 Rappen therefore exists only there (ADR-0004).
- A sale started on a mobile device must be handed over to the central till when the customer wants to pay cash.
- The rule is checked on the server, not only hidden in the user interface.

Still to clarify:

1. Card payment on mobile: one terminal per device, a few shared terminals or paying directly on the phone?
2. TWINT on mobile: QR code on the staff member's device?
3. Vouchers: redeemable everywhere or only at the central till?
4. Receipts on mobile: by e-mail, QR code or print-out on a central printer?
5. Returns with cash refunds: only at the central till?
