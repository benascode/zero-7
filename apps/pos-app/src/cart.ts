import { rappen, type Rappen } from '@zero7/shared';

export interface CartLine {
  variantId: string;
  name: string;
  variant: string;
  /** Display only: the pos service prices the receipt from the commerce core. */
  unitPrice: Rappen;
  qty: number;
}

export type CartAction =
  | { type: 'add'; item: Omit<CartLine, 'qty'> }
  | { type: 'inc'; variantId: string }
  | { type: 'dec'; variantId: string }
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
      return lines.flatMap((l) =>
        l.variantId !== action.variantId ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : [],
      );
    case 'clear':
      return [];
  }
}

export function cartTotal(lines: CartLine[]): Rappen {
  return rappen(lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0));
}
