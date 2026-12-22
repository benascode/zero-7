import {
  applyDiscounts,
  DiscountError,
  roundTo5Rappen,
  rappen,
  type Discount,
} from '@zero7/shared';

export const paymentMethods = ['cash', 'card', 'twint'] as const;
export type PaymentMethod = (typeof paymentMethods)[number];

/** A line as priced by the commerce core (never by the till). */
export interface PricedLine {
  variantId: string;
  sku: string;
  name: string;
  quantity: number;
  /** Unit price incl. VAT in Rappen. */
  unitPriceRappen: number;
  /** VAT rate in basis points (8.1 % = 810). */
  vatRateBp: number;
}

/** A line as booked: with its discounts. Receipts from before discounts have none. */
export interface ReceiptLine extends PricedLine {
  discount?: Discount;
  lineDiscountRappen?: number;
  receiptDiscountRappen?: number;
  /** What the customer paid for the line (or gets back, on a refund). */
  netRappen?: number;
}

/** Net amount of a stored line; old receipts without discounts paid the full price. */
export const lineNet = (l: ReceiptLine): number => l.netRappen ?? l.unitPriceRappen * l.quantity;

export interface VatLine {
  rateBp: number;
  grossRappen: number;
  vatRappen: number;
}

export interface ReceiptTotals {
  /** Sum of all lines incl. VAT, after discounts (negative on a refund). */
  totalRappen: number;
  /** Cash only: difference to the amount paid after 5-Rappen rounding (ADR-0004). */
  roundingRappen: number;
  /** Amount the customer pays (negative: gets back). */
  payableRappen: number;
  /** Sum of all discounts. */
  discountRappen: number;
  vat: VatLine[];
}

export class ReceiptRuleError extends Error {}

/**
 * Totals of a receipt. Rules (specification A2, ADR-0004): cash only at a register with
 * a cash drawer; the 5-Rappen rounding applies to cash only; VAT per rate on the rate's
 * gross total (Swiss prices include VAT).
 */
export function receiptTotals(
  lines: readonly (PricedLine & { discount?: Discount })[],
  payment: PaymentMethod,
  register: { cashDrawer: boolean },
  receiptDiscount?: Discount,
): ReceiptTotals & { lines: ReceiptLine[] } {
  if (lines.length === 0) {
    throw new ReceiptRuleError('a receipt needs at least one line');
  }
  if (payment === 'cash' && !register.cashDrawer) {
    throw new ReceiptRuleError('cash is only accepted at the central register');
  }
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw new ReceiptRuleError(`invalid quantity for ${l.sku}`);
    }
  }
  let discounted;
  try {
    discounted = applyDiscounts(
      lines.map((l) => ({ grossRappen: l.unitPriceRappen * l.quantity, discount: l.discount })),
      receiptDiscount,
    );
  } catch (err) {
    if (err instanceof DiscountError) throw new ReceiptRuleError(err.message);
    throw err;
  }
  const booked: ReceiptLine[] = lines.map((l, i) => {
    const d = discounted.lines.at(i)!;
    return {
      ...l,
      lineDiscountRappen: d.lineDiscountRappen,
      receiptDiscountRappen: d.receiptDiscountRappen,
      netRappen: d.netRappen,
    };
  });
  const total = discounted.totalRappen;
  const payable = payment === 'cash' ? roundTo5Rappen(rappen(total)) : total;
  return {
    totalRappen: total,
    roundingRappen: payable - total,
    payableRappen: payable,
    discountRappen: discounted.discountRappen,
    vat: vatLines(booked.map((l) => ({ rateBp: l.vatRateBp, gross: lineNet(l) }))),
    lines: booked,
  };
}

/** VAT per rate on the rate's gross total (Swiss prices include VAT); highest rate first. */
function vatLines(parts: readonly { rateBp: number; gross: number }[]): VatLine[] {
  const byRate = new Map<number, number>();
  for (const p of parts) byRate.set(p.rateBp, (byRate.get(p.rateBp) ?? 0) + p.gross);
  return [...byRate.entries()]
    .sort(([a], [b]) => b - a)
    .map(([rateBp, grossRappen]) => ({
      rateBp,
      grossRappen,
      vatRappen: Math.round((grossRappen * rateBp) / (10_000 + rateBp)),
    }));
}

/** What earlier counter-receipts of a sale already refunded (positive amounts). */
export interface RefundedSoFar {
  totalRappen: number;
  payableRappen: number;
  vat: readonly VatLine[];
}

export const NOTHING_REFUNDED: RefundedSoFar = { totalRappen: 0, payableRappen: 0, vat: [] };

/**
 * Totals of a counter-receipt (storno or return): the refunded lines with their amounts,
 * paid back with the original payment method. Amounts are negative. Cash rounding and VAT
 * are computed on everything refunded so far minus what earlier counter-receipts booked:
 * returns in several steps never pay out more than the sale took in, and a sale returned
 * completely is reversed exactly.
 */
export function refundTotals(
  lines: readonly ReceiptLine[],
  payment: PaymentMethod,
  before: RefundedSoFar = NOTHING_REFUNDED,
): ReceiptTotals {
  if (lines.length === 0) throw new ReceiptRuleError('a receipt needs at least one line');
  const refunded = lines.reduce((s, l) => s + lineNet(l), 0);
  const cumulative = before.totalRappen + refunded;
  const paidOut =
    payment === 'cash' ? roundTo5Rappen(rappen(cumulative)) - before.payableRappen : refunded;
  const earlier = new Map(before.vat.map((v) => [v.rateBp, v]));
  const now = vatLines(lines.map((l) => ({ rateBp: l.vatRateBp, gross: lineNet(l) })));
  const total = vatLines([
    ...now.map((v) => ({ rateBp: v.rateBp, gross: v.grossRappen })),
    ...before.vat
      .filter((v) => now.some((n) => n.rateBp === v.rateBp))
      .map((v) => ({ rateBp: v.rateBp, gross: v.grossRappen })),
  ]);
  return {
    totalRappen: negative(refunded),
    roundingRappen: refunded - paidOut,
    payableRappen: negative(paidOut),
    // Negative: the discounts of the refunded units are reversed too.
    discountRappen: negative(
      lines.reduce((s, l) => s + l.unitPriceRappen * l.quantity - lineNet(l), 0),
    ),
    vat: total.map((v) => {
      const e = earlier.get(v.rateBp);
      return {
        rateBp: v.rateBp,
        grossRappen: negative(v.grossRappen - (e?.grossRappen ?? 0)),
        vatRappen: negative(v.vatRappen - (e?.vatRappen ?? 0)),
      };
    }),
  };
}

/** Negated without -0: stored amounts must compare equal after a round trip through JSON. */
function negative(amount: number): number {
  return 0 - amount;
}

/** Swiss VAT rates come from Vendure as percent (8.1); stored as basis points. */
export function percentToBp(percent: number): number {
  return Math.round(percent * 100);
}
