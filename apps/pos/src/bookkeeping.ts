import type { PaymentMethod } from './receipt.js';

/** Account numbers of the chart of accounts the closing of a session is booked to. */
export interface BookkeepingAccounts {
  cash: string;
  card: string;
  twint: string;
  revenue: string;
  rounding: string;
  cashDifference: string;
  /** Card/TWINT refunds Stripe refused: owed to the customer. */
  refundsDue: string;
}

/** What a closed session took, from its receipts (counter-receipts are negative). */
export interface SessionTotals {
  sessionId: string;
  register: string;
  closedAt: Date;
  byPayment: Record<PaymentMethod, number>;
  /** Gross per VAT rate (after discounts). */
  vat: { rateBp: number; grossRappen: number }[];
  /** Before cash rounding. */
  totalRappen: number;
  roundingRappen: number;
  /** Counted minus expected cash (central register). */
  differenceRappen: number;
  /**
   * Counter-receipts whose Stripe refund was refused (positive): still owed to the customer,
   * not paid out of the card/TWINT clearing. byPayment leaves them out.
   */
  refundsDueRappen: number;
}

/** One line of a compound entry: one account on one side; revenue lines carry the VAT rate. */
export interface EntryLine {
  side: 'debit' | 'credit';
  account: string;
  amountRappen: number;
  vatRateBp?: number;
  text: string;
}

/** The compound entry of a session: the money taken against revenue, rounding, differences. */
export interface SessionEntry {
  date: string;
  reference: string;
  lines: EntryLine[];
}

/** Reference of the entry of a session (document number in the books), at most 80 characters. */
export const sessionReference = (sessionId: string) => `zero7 ${sessionId}`;
/** Reference of the correction of a refund that failed after it had succeeded. */
export const correctionReference = (receiptId: string) => `zero7 refund ${receiptId}`;

/** A refund that Stripe reported failed after the books took it as paid back. */
export interface RefundCorrection {
  receiptId: string;
  receiptNumber: string;
  payment: 'card' | 'twint';
  amountRappen: number;
  createdAt: Date;
}

/** The money stays in the card/TWINT clearing and is owed to the customer instead. */
export function correctionEntry(c: RefundCorrection, accounts: BookkeepingAccounts): SessionEntry {
  const text = `Rückzahlung abgelehnt ${c.receiptNumber}`;
  return {
    date: swissDate(c.createdAt),
    reference: correctionReference(c.receiptId),
    lines: [
      { side: 'debit', account: accounts[c.payment], amountRappen: c.amountRappen, text },
      { side: 'credit', account: accounts.refundsDue, amountRappen: c.amountRappen, text },
    ],
  };
}

/** Swiss calendar day of an instant. */
export const swissDate = (at: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(at);

const PAYMENT_TEXT: Record<PaymentMethod, string> = {
  cash: 'Bar',
  card: 'Karte',
  twint: 'TWINT',
};

/**
 * Debit the money accounts (cash incl. the counted difference, card, TWINT), credit revenue
 * per VAT rate, rounding and the cash difference. Negative sums (more refunded than sold)
 * change side; zero lines are left out. Throws if debit and credit do not match.
 */
export function sessionEntry(t: SessionTotals, accounts: BookkeepingAccounts): SessionEntry {
  const text = `Kasse ${t.register} ${swissDate(t.closedAt)}`;
  const lines: EntryLine[] = [];
  const add = (
    side: EntryLine['side'],
    account: string,
    amount: number,
    extra: Partial<EntryLine>,
  ) => {
    if (amount === 0) return;
    const flipped = amount < 0 ? (side === 'debit' ? 'credit' : 'debit') : side;
    lines.push({ side: flipped, account, amountRappen: Math.abs(amount), text, ...extra });
  };
  add('debit', accounts.cash, t.byPayment.cash + t.differenceRappen, { text: `${text} Bar` });
  add('debit', accounts.card, t.byPayment.card, { text: `${text} ${PAYMENT_TEXT.card}` });
  add('debit', accounts.twint, t.byPayment.twint, { text: `${text} ${PAYMENT_TEXT.twint}` });
  for (const v of [...t.vat].sort((a, b) => b.rateBp - a.rateBp)) {
    add('credit', accounts.revenue, v.grossRappen, { vatRateBp: v.rateBp });
  }
  // Sales without VAT lines (seller without VAT number): revenue without tax.
  const untaxed = t.totalRappen - t.vat.reduce((sum, v) => sum + v.grossRappen, 0);
  add('credit', accounts.revenue, untaxed, {});
  add('credit', accounts.rounding, t.roundingRappen, { text: `${text} Rundung` });
  add('credit', accounts.cashDifference, t.differenceRappen, { text: `${text} Kassendifferenz` });
  add('credit', accounts.refundsDue, t.refundsDueRappen, { text: `${text} Rückzahlung offen` });

  const sum = (side: EntryLine['side']) =>
    lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountRappen, 0);
  if (sum('debit') !== sum('credit')) {
    throw new Error(`session ${t.sessionId}: debit ${sum('debit')} != credit ${sum('credit')}`);
  }
  return { date: swissDate(t.closedAt), reference: sessionReference(t.sessionId), lines };
}

const CSV_HEADER = ['Datum', 'Referenz', 'Soll', 'Haben', 'Betrag', 'MWST', 'Text'];

/** A CSV cell: quoted when needed; formula starts are neutralised for spreadsheets. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * Compound entries as CSV (semicolon, UTF-8 with BOM for spreadsheets, CHF with a point):
 * one row per line, the account in "Soll" or "Haben", the VAT rate in percent.
 */
export function entriesCsv(entries: readonly SessionEntry[]): string {
  const rows = [CSV_HEADER];
  for (const e of entries) {
    for (const l of e.lines) {
      rows.push([
        e.date,
        e.reference,
        l.side === 'debit' ? l.account : '',
        l.side === 'credit' ? l.account : '',
        (l.amountRappen / 100).toFixed(2),
        l.vatRateBp === undefined ? '' : (l.vatRateBp / 100).toFixed(1),
        l.text,
      ]);
    }
  }
  return `\uFEFF${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}
