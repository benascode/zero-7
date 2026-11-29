import { rappen, type Rappen } from '@zero7/shared';

export interface CartLine {
  ean: string;
  name: string;
  variant: string;
  unitPrice: Rappen;
  qty: number;
}

export type CartAction =
  | { type: 'add'; item: Omit<CartLine, 'qty'> }
  | { type: 'inc'; ean: string }
  | { type: 'dec'; ean: string }
  | { type: 'clear' };

export function cartReducer(lines: CartLine[], action: CartAction): CartLine[] {
  switch (action.type) {
    case 'add': {
      const found = lines.find((l) => l.ean === action.item.ean);
      if (found)
        return lines.map((l) => (l.ean === action.item.ean ? { ...l, qty: l.qty + 1 } : l));
      return [...lines, { ...action.item, qty: 1 }];
    }
    case 'inc':
      return lines.map((l) => (l.ean === action.ean ? { ...l, qty: l.qty + 1 } : l));
    case 'dec':
      return lines.flatMap((l) =>
        l.ean !== action.ean ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : [],
      );
    case 'clear':
      return [];
  }
}

export function cartTotal(lines: CartLine[]): Rappen {
  return rappen(lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0));
}

/**
 * Demo-Katalog bis zur Anbindung an die Vendure Admin-API (Phase „Ladenkasse“).
 * EAN-Codes sind gültige Testcodes.
 */
export const DEMO_CATALOG: ReadonlyArray<Omit<CartLine, 'qty'>> = [
  {
    ean: '7640000001015',
    name: 'Body Bio-Baumwolle',
    variant: '62 · Salbei',
    unitPrice: rappen(2490),
  },
  { ean: '7640000001022', name: 'Regenjacke', variant: '104 · Gelb', unitPrice: rappen(8990) },
  { ean: '7640000001039', name: 'Lauflernschuhe', variant: '21 · Braun', unitPrice: rappen(6490) },
  {
    ean: '7640000001046',
    name: 'Kuscheltier Hase',
    variant: 'Einheitsgrösse',
    unitPrice: rappen(3290),
  },
];
