import { roundTo5Rappen, rappen } from '@zero7/shared';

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

export interface VatLine {
  rateBp: number;
  grossRappen: number;
  vatRappen: number;
}

export interface ReceiptTotals {
  /** Sum of all lines incl. VAT. */
  totalRappen: number;
  /** Cash only: difference to the amount paid after 5-Rappen rounding (ADR-0004). */
  roundingRappen: number;
  /** Amount the customer pays. */
  payableRappen: number;
  vat: VatLine[];
}

export class ReceiptRuleError extends Error {}

/**
 * Totals of a receipt. Rules (specification A2, ADR-0004): cash only at a register with
 * a cash drawer; the 5-Rappen rounding applies to cash only; VAT per rate on the rate's
 * gross total (Swiss prices include VAT).
 */
export function receiptTotals(
  lines: readonly PricedLine[],
  payment: PaymentMethod,
  register: { cashDrawer: boolean },
): ReceiptTotals {
  if (lines.length === 0) {
    throw new ReceiptRuleError('a receipt needs at least one line');
  }
  if (payment === 'cash' && !register.cashDrawer) {
    throw new ReceiptRuleError('cash is only accepted at the central register');
  }
  const byRate = new Map<number, number>();
  let total = 0;
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw new ReceiptRuleError(`invalid quantity for ${l.sku}`);
    }
    const gross = l.unitPriceRappen * l.quantity;
    total += gross;
    byRate.set(l.vatRateBp, (byRate.get(l.vatRateBp) ?? 0) + gross);
  }
  const vat = [...byRate.entries()]
    .sort(([a], [b]) => b - a)
    .map(([rateBp, grossRappen]) => ({
      rateBp,
      grossRappen,
      vatRappen: Math.round((grossRappen * rateBp) / (10_000 + rateBp)),
    }));
  const payable = payment === 'cash' ? roundTo5Rappen(rappen(total)) : total;
  return { totalRappen: total, roundingRappen: payable - total, payableRappen: payable, vat };
}

/** Swiss VAT rates come from Vendure as percent (8.1); stored as basis points. */
export function percentToBp(percent: number): number {
  return Math.round(percent * 100);
}
