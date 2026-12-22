import { createEvent } from '@zero7/contracts';
import { describe, expect, it } from 'vitest';
import {
  CANCELLATION_WAIT_MS,
  deferCancellation,
  SALE_MAX_WAIT_MS,
  movementsFor,
  saleMissing,
} from './event-handlers.js';

const line = {
  sku: 'B-100',
  variantId: '12',
  quantity: 2,
  unitPriceRappen: 2490,
};

describe('movementsFor', () => {
  it('books items added to a placed order where commerce allocated them', () => {
    const modified = createEvent('commerce.order.modified', 'commerce', {
      orderCode: 'Z7-1',
      lines: [
        {
          sku: 'B-100',
          variantId: '12',
          quantity: 3,
          locations: [{ location: 'storeroom', quantity: 2 }],
        },
      ],
    });
    expect(movementsFor(modified, 'shop')).toEqual([
      {
        variantId: '12',
        sku: 'B-100',
        location: 'storeroom',
        type: 'sale',
        quantity: -2,
        reference: 'Z7-1',
        online: true,
      },
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'sale',
        quantity: -1,
        reference: 'Z7-1',
        online: true,
      },
    ]);
  });

  it('waits a while for the sale before returning a cancelled order', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    expect(deferCancellation('2026-12-19T11:59:00Z', now)).toBe(true);
    expect(
      deferCancellation(new Date(now.getTime() - CANCELLATION_WAIT_MS).toISOString(), now),
    ).toBe(false);
  });

  it('knows from the placing time whether the sale is still on the way', () => {
    const now = new Date('2026-12-19T12:00:00Z');
    const cutover = new Date('2026-12-01T00:00:00Z');
    const old = '2026-12-19T10:00:00Z'; // cancellation long ago (outage)
    // Placed after the cutover: waits for a late sale (an outage of hours) ...
    expect(deferCancellation(old, now, '2026-12-10T09:00:00Z', cutover)).toBe(true);
    // ... but not for ever: the old version placed it during the rollout, no sale comes.
    const dayAgo = new Date(now.getTime() - SALE_MAX_WAIT_MS).toISOString();
    expect(deferCancellation(dayAgo, now, '2026-12-10T09:00:00Z', cutover)).toBe(false);
    // Placed before: its sale was never booked here, no waiting.
    expect(deferCancellation('2026-12-19T11:59:00Z', now, '2026-11-30T09:00:00Z', cutover)).toBe(
      false,
    );
    // No stock movement yet: everything is older than the service.
    expect(deferCancellation(old, now, '2026-12-10T09:00:00Z', null)).toBe(false);
  });

  it('treats a cancellation as early until all its units have a booked sale', () => {
    const lines = [
      { variantId: '1', sku: 'A', quantity: 2 },
      { variantId: '2', sku: 'B', quantity: 1 },
    ];
    // Only the sale of an item added later (B) is booked: A's sale is still on the way.
    expect(saleMissing({ lines }, new Map([['2', { shop: 1, storeroom: 0 }]]))).toBe(true);
    expect(
      saleMissing(
        { lines },
        new Map([
          ['1', { shop: 1, storeroom: 1 }],
          ['2', { shop: 0, storeroom: 1 }],
        ]),
      ),
    ).toBe(false);
  });

  it('books online sales and returns at the online location', () => {
    const placed = createEvent('commerce.order.placed', 'commerce', {
      orderCode: 'Z7-1',
      channel: 'web',
      lines: [line],
      totalRappen: 4980,
    });
    expect(movementsFor(placed, 'storeroom')).toEqual([
      {
        variantId: '12',
        sku: 'B-100',
        location: 'storeroom',
        type: 'sale',
        quantity: -2,
        reference: 'Z7-1',
        online: true,
      },
    ]);
    const cancelled = createEvent('commerce.order.cancelled', 'commerce', {
      orderCode: 'Z7-1',
      lines: [{ sku: 'B-100', variantId: '12', quantity: 2 }],
    });
    expect(movementsFor(cancelled, 'storeroom')[0]).toMatchObject({
      type: 'return',
      quantity: 2,
    });
  });

  it('books online sales where commerce allocated them and returns them there', () => {
    const placed = createEvent('commerce.order.placed', 'commerce', {
      orderCode: 'Z7-2',
      channel: 'web',
      lines: [
        {
          ...line,
          quantity: 4,
          locations: [{ location: 'shop', quantity: 3 }],
        },
      ],
      totalRappen: 9960,
    });
    expect(movementsFor(placed, 'storeroom').map((m) => [m.location, m.quantity])).toEqual([
      ['shop', -3],
      ['storeroom', -1],
    ]);
    const cancelled = createEvent('commerce.order.cancelled', 'commerce', {
      orderCode: 'Z7-2',
      lines: [{ sku: 'B-100', variantId: '12', quantity: 3 }],
    });
    // Sold: shop 3, storeroom 1. The online location is refilled first, then the shop.
    const sold = new Map([['12', { shop: 3, storeroom: 1 }]]);
    expect(
      movementsFor(cancelled, 'storeroom', sold).map((m) => [m.location, m.type, m.quantity]),
    ).toEqual([
      ['storeroom', 'return', 1],
      ['shop', 'return', 2],
    ]);
    // Nothing booked for the order (e.g. events before the cutover): online location.
    expect(movementsFor(cancelled, 'storeroom').map((m) => [m.location, m.quantity])).toEqual([
      ['storeroom', 3],
    ]);
  });

  it('ignores commerce orders of the till channel and books till receipts at their location', () => {
    const placed = createEvent('commerce.order.placed', 'commerce', {
      orderCode: 'Z7-2',
      channel: 'pos',
      lines: [line],
      totalRappen: 4980,
    });
    expect(movementsFor(placed, 'storeroom')).toEqual([]);
    const receipt = createEvent('pos.receipt.completed', 'pos', {
      receiptNumber: 'K1-0001',
      sessionId: 's1',
      location: 'shop',
      lines: [line],
      totalRappen: 4980,
      payment: 'cash',
    });
    expect(movementsFor(receipt, 'storeroom')[0]).toMatchObject({
      location: 'shop',
      quantity: -2,
      reference: 'K1-0001',
    });
  });

  it('books the units of a storno or return back at the till location', () => {
    const refund = createEvent('pos.receipt.refunded', 'pos', {
      receiptNumber: 'K1-0002',
      originalReceiptNumber: 'K1-0001',
      kind: 'return',
      sessionId: 's1',
      location: 'storeroom',
      lines: [{ ...line, quantity: 1 }],
      totalRappen: 2490,
      payment: 'card',
    });
    expect(movementsFor(refund, 'shop')).toEqual([
      expect.objectContaining({
        location: 'storeroom',
        type: 'return',
        quantity: 1,
        reference: 'K1-0002',
        historicalSku: true,
      }),
    ]);
  });

  it('ignores unrelated events', () => {
    const e = createEvent('inventory.reorder.required', 'inventory', {
      sku: 'B',
      variantId: '1',
      onHand: 0,
      minimum: 1,
    });
    expect(movementsFor(e, 'shop')).toEqual([]);
  });
});
