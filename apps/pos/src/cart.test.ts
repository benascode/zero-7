import { describe, expect, it } from 'vitest';
import { cartReducer, cartTotal, DEMO_CATALOG, type CartLine } from './cart';
import { isValidGtin } from './scanner';

const body = DEMO_CATALOG[0]!;

describe('cartReducer', () => {
  it('fasst denselben Artikel zu einer Zeile zusammen', () => {
    let cart: CartLine[] = [];
    cart = cartReducer(cart, { type: 'add', item: body });
    cart = cartReducer(cart, { type: 'add', item: body });
    expect(cart).toHaveLength(1);
    expect(cart[0]!.qty).toBe(2);
    expect(cartTotal(cart)).toBe(4980);
  });

  it('entfernt die Zeile bei Menge 0', () => {
    const cart = cartReducer([{ ...body, qty: 1 }], { type: 'dec', ean: body.ean });
    expect(cart).toEqual([]);
  });
});

describe('Demo-Katalog', () => {
  it('enthält nur gültige EAN-Codes', () => {
    for (const item of DEMO_CATALOG) expect(isValidGtin(item.ean)).toBe(true);
  });
});
