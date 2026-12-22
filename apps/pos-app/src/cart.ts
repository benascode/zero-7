import {
  applyDiscounts,
  DiscountError,
  rappen,
  type Discount,
  type DiscountResult,
  type Rappen,
} from '@zero7/shared';

export interface CartLine {
  variantId: string;
  name: string;
  variant: string;
  /** Display only: the pos service prices the receipt from the commerce core. */
  unitPrice: Rappen;
  qty: number;
  /** Entered at the till; the pos service applies the same rules (@zero7/shared). */
  discount?: Discount;
}

export type CartAction =
  | { type: 'add'; item: Omit<CartLine, 'qty'> }
  | { type: 'inc'; variantId: string }
  | { type: 'dec'; variantId: string }
  | { type: 'discount'; variantId: string; discount?: Discount }
  | { type: 'clear' };

export function cartReducer(lines: CartLine[], action: CartAction): CartLine[] {
  switch (action.type) {
    case 'add': {
      const found = lines.find((l) => l.variantId === action.item.variantId);
      if (found)
        return lines.map((l) =>
          l.variantId === action.item.variantId ? { ...l, qty: l.qty + 1 } : l,
        );
      return [...lines, { ...action.item, qty: 1 }];
    }
    case 'inc':
      return lines.map((l) => (l.variantId === action.variantId ? { ...l, qty: l.qty + 1 } : l));
    case 'dec':
      return lines.flatMap((l) => {
        if (l.variantId !== action.variantId) return [l];
        if (l.qty <= 1) return [];
        const qty = l.qty - 1;
        // A fixed discount may not be more than what is left of the line.
        const tooHigh = l.discount?.kind === 'amount' && l.discount.rappen > l.unitPrice * qty;
        return [{ ...l, qty, ...(tooHigh && { discount: undefined }) }];
      });
    case 'discount':
      return lines.map((l) =>
        l.variantId === action.variantId ? { ...l, discount: action.discount } : l,
      );
    case 'clear':
      return [];
  }
}

/** Totals after discounts; null if a discount is higher than what it applies to. */
export function cartTotals(lines: CartLine[], receiptDiscount?: Discount): DiscountResult | null {
  try {
    return applyDiscounts(
      lines.map((l) => ({ grossRappen: l.unitPrice * l.qty, discount: l.discount })),
      receiptDiscount,
    );
  } catch (err) {
    if (err instanceof DiscountError) return null;
    throw err;
  }
}

export function cartTotal(lines: CartLine[], receiptDiscount?: Discount): Rappen {
  return rappen(cartTotals(lines, receiptDiscount)?.totalRappen ?? 0);
}

/** Reads a discount as typed at the till: percent ("10", "12.5") or francs ("5", "4.90"). */
export function parseDiscount(input: string, unit: 'percent' | 'chf'): Discount | null {
  const text = input.trim().replace(',', '.');
  const [whole = '', fraction = '', ...more] = text.split('.');
  if (more.length > 0 || !/^\d{1,7}$/.test(whole) || !/^\d{0,2}$/.test(fraction)) return null;
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (hundredths <= 0) return null;
  if (unit === 'percent') {
    return hundredths <= 10_000 ? { kind: 'percent', basisPoints: hundredths } : null;
  }
  return { kind: 'amount', rappen: hundredths };
}
