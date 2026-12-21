import { rappen } from '@zero7/shared';
import { describe, expect, it } from 'vitest';
import { isReceiptOf, parsePosResponse } from './api/pos';
import { cartReducer, cartTotal, type CartLine } from './cart';

const body = { variantId: '12', name: 'Body', variant: '62 · Salbei', unitPrice: rappen(2490) };

describe('cartReducer', () => {
  it('merges the same variant into one line', () => {
    let cart: CartLine[] = [];
    cart = cartReducer(cart, { type: 'add', item: body });
    cart = cartReducer(cart, { type: 'add', item: body });
    expect(cart).toHaveLength(1);
    expect(cart[0]!.qty).toBe(2);
    expect(cartTotal(cart)).toBe(4980);
  });

  it('removes the line at quantity 0', () => {
    const cart = cartReducer([{ ...body, qty: 1 }], { type: 'dec', variantId: '12' });
    expect(cart).toEqual([]);
  });
});

describe('parsePosResponse', () => {
  it("shows the server's business messages", () => {
    expect(() =>
      parsePosResponse(422, { message: 'cash is only accepted at the central register' }),
    ).toThrow('Bargeld nur an der zentralen Kasse');
    expect(() => parsePosResponse(422, { message: 'unknown variant 99' })).toThrow(
      'Artikel unbekannt',
    );
    expect(() => parsePosResponse(401, undefined)).toThrow('Nicht angemeldet');
    expect(() =>
      parsePosResponse(403, { message: 'this device is not paired with the register' }),
    ).toThrow('nicht mit dieser Kasse gekoppelt');
    expect(() => parsePosResponse(500, undefined)).toThrow('Server');
    // No JSON from the service (proxy page): the outcome is unknown, not a rejection.
    for (const status of [400, 404, 409, 422]) {
      expect(() => parsePosResponse(status, undefined)).toThrow(
        expect.objectContaining({ kind: 'server' }),
      );
    }
    expect(parsePosResponse(201, { number: '2026-000001' })).toEqual({ number: '2026-000001' });
  });
});

describe('isReceiptOf', () => {
  it('accepts only the receipt of this sale', () => {
    const r = { id: 'a', number: '2026-000001', payableRappen: 2490, roundingRappen: 0 };
    expect(isReceiptOf(r, 'a')).toBe(true);
    expect(isReceiptOf(r, 'b')).toBe(false);
    expect(isReceiptOf(undefined, 'a')).toBe(false);
    expect(isReceiptOf({ ...r, payableRappen: '24.90' }, 'a')).toBe(false);
  });
});
