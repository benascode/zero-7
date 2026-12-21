import { describe, expect, it } from 'vitest';
import { withhold } from './stock-sync';

describe('withhold', () => {
  const levels = [
    { location: 'shop' as const, quantity: 2 },
    { location: 'storeroom' as const, quantity: 5 },
  ];

  it('takes units not booked yet off where the most is free', () => {
    expect(withhold(levels, 0)).toEqual(levels);
    expect(withhold(levels, 6)).toEqual([
      { location: 'shop', quantity: 1 },
      { location: 'storeroom', quantity: 0 },
    ]);
  });

  it('takes pending units off where Vendure allocated them first', () => {
    // The shop's only unit is allocated; the storeroom must not lose a unit instead.
    const one = [
      { location: 'shop' as const, quantity: 1 },
      { location: 'storeroom' as const, quantity: 5 },
    ];
    expect(withhold(one, 1, { shop: 1, storeroom: 0 })).toEqual([
      { location: 'shop', quantity: 0 },
      { location: 'storeroom', quantity: 5 },
    ]);
    // More pending than allocated there: the rest where the most is free.
    expect(withhold(one, 3, { shop: 1, storeroom: 0 })).toEqual([
      { location: 'shop', quantity: 0 },
      { location: 'storeroom', quantity: 3 },
    ]);
  });

  it('puts more than the stock on the first location and never changes its input', () => {
    expect(withhold(levels, 9)).toEqual([
      { location: 'shop', quantity: -2 },
      { location: 'storeroom', quantity: 0 },
    ]);
    expect(levels[0]!.quantity).toBe(2);
  });
});
