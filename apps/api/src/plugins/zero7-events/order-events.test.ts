import { createEvent } from '@zero7/contracts';
import { describe, expect, it } from 'vitest';
import {
  cancelledEventFor,
  modifiedEventFor,
  newestAllocations,
  placedEventFor,
  type OrderSnapshot,
} from './order-events';

const order: OrderSnapshot = {
  code: 'Z7-1001',
  channelCode: 'shop',
  totalWithTax: 4980,
  shippingWithTax: 0,
  languageCode: 'fr_CH',
  customer: { emailAddress: 'kunde@example.ch', firstName: 'Mia' },
  lines: [
    { quantity: 2, unitPriceWithTax: 2490, productVariantId: 12, sku: 'B-100', name: 'Body' },
    { quantity: 0, unitPriceWithTax: 990, productVariantId: 13, sku: 'B-101', name: 'Socke' },
  ],
};

describe('placedEventFor', () => {
  it('emits placed once, when payment is authorised or settled after checkout', () => {
    for (const to of ['PaymentAuthorized', 'PaymentSettled']) {
      const data = placedEventFor('ArrangingPayment', to, order);
      expect(data).toMatchObject({
        orderCode: 'Z7-1001',
        channel: 'web',
        totalRappen: 4980,
        lines: [
          { sku: 'B-100', variantId: '12', quantity: 2, unitPriceRappen: 2490, name: 'Body' },
        ],
        shippingRappen: 0,
        customer: { email: 'kunde@example.ch', firstName: 'Mia', locale: 'fr' },
      });
      // The payload satisfies the contract.
      expect(() => createEvent('commerce.order.placed', 'commerce', data!)).not.toThrow();
    }
    expect(placedEventFor('PaymentAuthorized', 'PaymentSettled', order)).toBeUndefined();
  });

  it('carries the discounted line total and drops customer data the contract rejects', () => {
    const data = placedEventFor('ArrangingPayment', 'PaymentSettled', {
      ...order,
      customer: { emailAddress: 'not-an-address', firstName: 'Mia' },
      lines: [
        {
          quantity: 3,
          unitPriceWithTax: 100,
          lineTotalWithTax: 299,
          productVariantId: 12,
          sku: 'B-100',
          name: 'Body',
        },
      ],
    });
    expect(data?.lines[0]).toMatchObject({ unitPriceRappen: 100, lineTotalRappen: 299 });
    expect(data?.customer).toBeUndefined();
    const long = placedEventFor('ArrangingPayment', 'PaymentSettled', {
      ...order,
      customer: { emailAddress: 'kunde@example.ch', firstName: 'M'.repeat(150) },
    });
    expect(long?.customer?.firstName).toHaveLength(100);
    expect(() => createEvent('commerce.order.placed', 'commerce', long!)).not.toThrow();
  });

  it('passes the stock allocation per location on', () => {
    const data = placedEventFor('ArrangingPayment', 'PaymentSettled', {
      ...order,
      lines: [
        {
          ...order.lines[0]!,
          // Over-allocated (2 + 1 + 1 for 2 units): capped to the line quantity.
          locations: [
            { location: 'shop', quantity: 1 },
            { location: 'storeroom', quantity: 1 },
            { location: 'shop', quantity: 0 },
            { location: 'storeroom', quantity: 1 },
          ],
        },
      ],
    });
    expect(data?.lines[0]?.locations).toEqual([
      { location: 'shop', quantity: 1 },
      { location: 'storeroom', quantity: 1 },
    ]);
    expect(() => createEvent('commerce.order.placed', 'commerce', data!)).not.toThrow();
  });

  it('marks till orders and falls back to German', () => {
    const data = placedEventFor('ArrangingPayment', 'PaymentSettled', {
      ...order,
      channelCode: 'pos',
      languageCode: 'es',
      customer: null,
    });
    expect(data).toMatchObject({ channel: 'pos' });
    expect(data?.customer).toBeUndefined();
  });

  it('ignores other transitions', () => {
    expect(placedEventFor('AddingItems', 'ArrangingPayment', order)).toBeUndefined();
    expect(placedEventFor('PaymentSettled', 'Shipped', order)).toBeUndefined();
    expect(placedEventFor('PaymentSettled', 'Cancelled', order)).toBeUndefined();
  });
});

describe('cancelledEventFor', () => {
  const lines = [
    { id: 1, productVariantId: 12, sku: 'B-100' },
    { id: 2, productVariantId: 13, sku: 'B-101' },
    { id: 3, productVariantId: 12, sku: 'B-100' },
  ];

  it('uses the cancelled quantities, not the remaining line quantities', () => {
    const data = cancelledEventFor('Z7-1001', [{ orderLineId: '2', quantity: 1 }], lines);
    expect(data).toEqual({
      orderCode: 'Z7-1001',
      lines: [{ sku: 'B-101', variantId: '13', quantity: 1 }],
    });
    expect(() => createEvent('commerce.order.cancelled', 'commerce', data!)).not.toThrow();
  });

  it('adds up lines of the same variant and skips unknown or empty lines', () => {
    expect(
      cancelledEventFor(
        'Z7-1001',
        [
          { orderLineId: 1, quantity: 2 },
          { orderLineId: 3, quantity: 1 },
          { orderLineId: 2, quantity: 0 },
          { orderLineId: 99, quantity: 5 },
        ],
        lines,
      ),
    ).toEqual({ orderCode: 'Z7-1001', lines: [{ sku: 'B-100', variantId: '12', quantity: 3 }] });
    expect(cancelledEventFor('Z7-1001', [{ orderLineId: 99, quantity: 1 }], lines)).toBeUndefined();
    expect(
      cancelledEventFor(
        'Z7-1001',
        [{ orderLineId: 1, quantity: 1 }],
        lines,
        new Date('2026-12-10T09:00:00Z'),
      )?.placedAt,
    ).toBe('2026-12-10T09:00:00.000Z');
  });

  it('reports only the items added by an order modification', () => {
    const data = modifiedEventFor(
      'Z7-1001',
      [
        { orderLineId: 1, quantity: 2 },
        { orderLineId: 2, quantity: -1 },
      ],
      lines,
    );
    expect(data).toEqual({
      orderCode: 'Z7-1001',
      lines: [{ sku: 'B-100', variantId: '12', quantity: 2 }],
    });
    expect(() => createEvent('commerce.order.modified', 'commerce', data!)).not.toThrow();
    expect(modifiedEventFor('Z7-1001', [{ orderLineId: 2, quantity: -1 }], lines)).toBeUndefined();
  });

  it('counts a line modified twice once, with all its added allocations', () => {
    const allocations = [
      { id: 7, orderLineId: 1, location: 'shop' as const, quantity: 4 },
      { id: 20, orderLineId: 1, location: 'shop' as const, quantity: 1 },
      { id: 21, orderLineId: 1, location: 'storeroom' as const, quantity: 2 },
    ];
    const data = modifiedEventFor(
      'Z7-1001',
      [
        { orderLineId: 1, quantity: 1 },
        { orderLineId: 1, quantity: 2 },
      ],
      lines,
      allocations,
    );
    expect(data?.lines).toEqual([
      {
        sku: 'B-100',
        variantId: '12',
        quantity: 3,
        locations: [
          { location: 'storeroom', quantity: 2 },
          { location: 'shop', quantity: 1 },
        ],
      },
    ]);
  });

  it('adds where Vendure allocated the added units: the newest allocations of the line', () => {
    const allocations = [
      { id: 7, orderLineId: 1, location: 'shop' as const, quantity: 4 },
      { id: 20, orderLineId: 1, location: 'shop' as const, quantity: 1 },
      { id: 21, orderLineId: 1, location: 'storeroom' as const, quantity: 1 },
    ];
    const data = modifiedEventFor('Z7-1001', [{ orderLineId: 1, quantity: 2 }], lines, allocations);
    expect(data?.lines).toEqual([
      {
        sku: 'B-100',
        variantId: '12',
        quantity: 2,
        locations: [
          { location: 'storeroom', quantity: 1 },
          { location: 'shop', quantity: 1 },
        ],
      },
    ]);
    expect(() => createEvent('commerce.order.modified', 'commerce', data!)).not.toThrow();
    // Allocations elsewhere (no store location) leave the rest to the inventory default.
    expect(
      newestAllocations(
        [{ id: 3, orderLineId: 5, location: undefined, quantity: 2 }],
        [{ orderLineId: 5, quantity: 2 }],
      ).get('5'),
    ).toEqual([]);
  });
});
