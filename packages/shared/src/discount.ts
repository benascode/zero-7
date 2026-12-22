/**
 * Discounts at the till, per line and per receipt. The device and the pos service use this
 * same code: the total the customer sees is the total the service books.
 */

/** A percentage in basis points (10 % = 1000) or a fixed amount in Rappen. */
export type Discount =
  { kind: 'percent'; basisPoints: number } | { kind: 'amount'; rappen: number };

export interface DiscountedLine {
  /** Unit price × quantity, before discounts. */
  grossRappen: number;
  /** Discount entered on the line. */
  lineDiscountRappen: number;
  /** Share of the receipt discount, spread over the lines by their amount. */
  receiptDiscountRappen: number;
  /** What the line costs after both discounts. */
  netRappen: number;
}

export interface DiscountResult {
  lines: DiscountedLine[];
  grossRappen: number;
  discountRappen: number;
  totalRappen: number;
}

export class DiscountError extends Error {}

function discountOf(base: number, discount: Discount | undefined): number {
  if (!discount) return 0;
  if (discount.kind === 'percent') {
    const bp = discount.basisPoints;
    if (!Number.isInteger(bp) || bp <= 0 || bp > 10_000) {
      throw new DiscountError('discount percentage out of range');
    }
    return Math.round((base * bp) / 10_000);
  }
  const amount = discount.rappen;
  if (!Number.isInteger(amount) || amount <= 0) throw new DiscountError('invalid discount amount');
  if (amount > base) throw new DiscountError('discount higher than the amount');
  return amount;
}

/** Spreads an amount over weights; the remainders go to the largest fractions (stable). */
function spread(amount: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (amount === 0 || sum === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (amount * w) / sum);
  const parts = exact.map(Math.floor);
  const rest = amount - parts.reduce((s, p) => s + p, 0);
  const order = exact
    .map((e, i) => ({ i, fraction: e - Math.floor(e) }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  const bonus = new Set(order.slice(0, rest).map((o) => o.i));
  return parts.map((p, i) => (bonus.has(i) ? p + 1 : p));
}

/** Applies the line discounts, then the receipt discount on what is left. */
export function applyDiscounts(
  lines: readonly { grossRappen: number; discount?: Discount }[],
  receiptDiscount?: Discount,
): DiscountResult {
  const afterLine = lines.map((l) => {
    const lineDiscountRappen = discountOf(l.grossRappen, l.discount);
    return { grossRappen: l.grossRappen, lineDiscountRappen };
  });
  const subtotal = afterLine.reduce((s, l) => s + l.grossRappen - l.lineDiscountRappen, 0);
  const receiptPart = spread(
    discountOf(subtotal, receiptDiscount),
    afterLine.map((l) => l.grossRappen - l.lineDiscountRappen),
  );
  const result = afterLine.map((l, i) => {
    const receiptDiscountRappen = receiptPart.at(i) ?? 0;
    return {
      ...l,
      receiptDiscountRappen,
      netRappen: l.grossRappen - l.lineDiscountRappen - receiptDiscountRappen,
    };
  });
  const grossRappen = result.reduce((s, l) => s + l.grossRappen, 0);
  const totalRappen = result.reduce((s, l) => s + l.netRappen, 0);
  return { lines: result, grossRappen, discountRappen: grossRappen - totalRappen, totalRappen };
}

/**
 * Whether a discount goes beyond the limit (basis points of the amount before discounts):
 * the receipt as a whole, or any single line with its share of the receipt discount.
 * Discounts are rounded to Rappen, so exactly the limit may come out a little above it:
 * each rounding step may add half a Rappen (a line: its own discount plus its share of
 * the receipt discount, spread by largest remainder, up to 1.5 Rappen; the receipt: half
 * a Rappen per line and for the receipt discount). Less than that is no real discount.
 */
export function exceedsDiscountLimit(result: DiscountResult, limitBasisPoints: number): boolean {
  // In 1/10000 Rappen, so the comparison stays exact.
  const over = (discount: number, gross: number, toleranceHalfRappen: number) =>
    discount * 10_000 > limitBasisPoints * gross + toleranceHalfRappen * 5_000;
  return (
    over(result.discountRappen, result.grossRappen, result.lines.length + 1) ||
    result.lines.some((l) => over(l.lineDiscountRappen + l.receiptDiscountRappen, l.grossRappen, 3))
  );
}

/** A line of the original receipt and what earlier refunds already took back from it. */
export interface RefundableLine {
  quantity: number;
  netRappen: number;
  refundedQuantity: number;
  refundedRappen: number;
}

/**
 * Amount to refund for `quantity` units of a line: the share of what the customer paid
 * for the line (discounts included) of all units refunded so far, minus what earlier
 * refunds paid. Rounding never adds up over several returns: the amounts are never
 * negative and a fully returned line adds up to exactly its amount.
 */
export function refundAmount(line: RefundableLine, quantity: number): number {
  const left = line.quantity - line.refundedQuantity;
  if (!Number.isInteger(quantity) || quantity <= 0 || quantity > left) {
    throw new DiscountError('refund quantity out of range');
  }
  const after = line.refundedQuantity + quantity;
  const entitled =
    after === line.quantity ? line.netRappen : Math.round((line.netRappen * after) / line.quantity);
  return entitled - line.refundedRappen;
}
