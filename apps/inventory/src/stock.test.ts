import { describe, expect, it } from 'vitest';
import { applyMovements, BookingError, changeReason, type VariantState } from './stock.js';

const state = (over: Partial<VariantState> = {}): VariantState => ({
  variantId: '12',
  sku: 'B-100',
  onHand: { shop: 2, storeroom: 8 },
  averageCost: 1000,
  lastCost: 1000,
  minStock: null,
  ...over,
});

describe('applyMovements', () => {
  it('keeps the current SKU when a return carries the one of an old receipt', () => {
    const r = applyMovements(state({ sku: 'B-200' }), [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'return',
        quantity: 1,
        historicalSku: true,
      },
    ]);
    expect(r.after.sku).toBe('B-200');
    expect(r.after.onHand.shop).toBe(3);
  });

  it('books a receipt and updates the moving average', () => {
    const r = applyMovements(state(), [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'storeroom',
        type: 'receipt',
        quantity: 10,
        unitCost: 1300,
      },
    ]);
    expect(r.after.onHand).toEqual({ shop: 2, storeroom: 18 });
    expect(r.after.averageCost).toBe(1150); // (10*1000 + 10*1300) / 20
    expect(r.after.lastCost).toBe(1300);
    expect(r.movements[0]).toMatchObject({
      quantity: 10,
      onHandAfter: 18,
      unitCost: 1300,
    });
  });

  it('books opening stock with its purchase price at both locations', () => {
    const r = applyMovements(
      state({
        onHand: { shop: 0, storeroom: 0 },
        averageCost: null,
        lastCost: null,
      }),
      [
        {
          variantId: '12',
          sku: 'B-100',
          location: 'shop',
          type: 'opening',
          quantity: 2,
          unitCost: 900,
        },
        {
          variantId: '12',
          sku: 'B-100',
          location: 'storeroom',
          type: 'opening',
          quantity: 4,
          unitCost: 900,
        },
      ],
    );
    expect(r.after).toMatchObject({
      onHand: { shop: 2, storeroom: 4 },
      averageCost: 900,
      lastCost: 900,
    });
    expect(() =>
      applyMovements(state(), [
        {
          variantId: '12',
          sku: 'B-100',
          location: 'shop',
          type: 'opening',
          quantity: -1,
        },
      ]),
    ).toThrow(BookingError);
  });

  it('transfers between locations', () => {
    const r = applyMovements(state(), [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'storeroom',
        type: 'transfer-out',
        quantity: -3,
      },
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'transfer-in',
        quantity: 3,
      },
    ]);
    expect(r.after.onHand).toEqual({ shop: 5, storeroom: 5 });
    expect(r.movements.map((m) => m.onHandAfter)).toEqual([5, 5]);
  });

  it('books the stocktake difference and skips an exact count', () => {
    const r = applyMovements(state(), [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'stocktake',
        countedTo: 1,
      },
      {
        variantId: '12',
        sku: 'B-100',
        location: 'storeroom',
        type: 'stocktake',
        countedTo: 8,
      },
    ]);
    expect(r.movements).toHaveLength(1);
    expect(r.movements[0]).toMatchObject({ quantity: -1, onHandAfter: 1 });
  });

  it('allows negative stock on sale (clarification list) and fires reorder once', () => {
    const before = state({ onHand: { shop: 1, storeroom: 2 }, minStock: 3 });
    const r = applyMovements(before, [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'sale',
        quantity: -2,
      },
    ]);
    expect(r.after.onHand.shop).toBe(-1);
    expect(r.reorder).toBe(true);
    expect(
      applyMovements(r.after, [
        {
          variantId: '12',
          sku: 'B-100',
          location: 'shop',
          type: 'sale',
          quantity: -1,
        },
      ]).reorder,
    ).toBe(false);
  });

  it('rejects invalid bookings', () => {
    const bad = [
      { location: 'shop', type: 'receipt', quantity: 0 },
      { location: 'shop', type: 'receipt', quantity: 1.5 },
      { location: 'shop', type: 'receipt', quantity: -1 },
      { location: 'shop', type: 'sale', quantity: 1 },
      { location: 'shop', type: 'correction', quantity: -1 },
      {
        location: 'shop',
        type: 'correction',
        quantity: -1,
        reason: 'other',
        comment: ' ',
      },
      { location: 'shop', type: 'sale', quantity: -1, unitCost: 100 },
      { location: 'shop', type: 'receipt', quantity: 1, unitCost: 1.5 },
      { location: 'shop', type: 'stocktake', countedTo: -1 },
    ] as const;
    for (const b of bad) {
      expect(
        () => applyMovements(state(), [{ variantId: '12', sku: 'B-100', ...b }]),
        JSON.stringify(b),
      ).toThrow();
    }
    expect(() =>
      applyMovements(state(), [
        {
          variantId: '99',
          sku: 'X',
          location: 'shop',
          type: 'receipt',
          quantity: 1,
        },
      ]),
    ).toThrow(BookingError);
  });

  it('accepts a correction with a reason', () => {
    const r = applyMovements(state(), [
      {
        variantId: '12',
        sku: 'B-100',
        location: 'shop',
        type: 'correction',
        quantity: -1,
        reason: 'damage',
      },
    ]);
    expect(r.movements[0]).toMatchObject({ reason: 'damage', onHandAfter: 1 });
  });

  it('maps movement types to event reasons', () => {
    expect(changeReason('transfer-in')).toBe('transfer');
    expect(changeReason('sale')).toBe('sale');
    expect(changeReason('opening')).toBe('stocktake');
  });
});
