import { rappen } from '@zero7/shared';
import { describe, expect, it } from 'vitest';
import { isReceiptOf, parsePosResponse } from './api/pos';
import { cartReducer, cartTotal, cartTotals, parseDiscount, type CartLine } from './cart';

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

describe('discounts', () => {
  const body = { variantId: '1', name: 'Body', variant: '62', unitPrice: rappen(2000) };

  it('totals with line and receipt discounts', () => {
    const lines = cartReducer(cartReducer([], { type: 'add', item: body }), {
      type: 'discount',
      variantId: '1',
      discount: { kind: 'percent', basisPoints: 1000 },
    });
    expect(cartTotal(lines)).toBe(1800);
    expect(cartTotal(lines, { kind: 'amount', rappen: 300 })).toBe(1500);
    expect(cartTotals(lines, { kind: 'amount', rappen: 5000 })).toBeNull();
  });

  it('drops a fixed discount that no longer fits after removing a unit', () => {
    let lines = cartReducer([], { type: 'add', item: body });
    lines = cartReducer(lines, { type: 'add', item: body });
    lines = cartReducer(lines, {
      type: 'discount',
      variantId: '1',
      discount: { kind: 'amount', rappen: 3000 },
    });
    expect(cartReducer(lines, { type: 'dec', variantId: '1' })[0]?.discount).toBeUndefined();
  });

  it('parses percent and francs as typed', () => {
    expect(parseDiscount('10', 'percent')).toEqual({ kind: 'percent', basisPoints: 1000 });
    expect(parseDiscount('12,5', 'percent')).toEqual({ kind: 'percent', basisPoints: 1250 });
    expect(parseDiscount('4.90', 'chf')).toEqual({ kind: 'amount', rappen: 490 });
    expect(parseDiscount('101', 'percent')).toBeNull();
    expect(parseDiscount('0', 'chf')).toBeNull();
    expect(parseDiscount('abc', 'chf')).toBeNull();
  });
});
