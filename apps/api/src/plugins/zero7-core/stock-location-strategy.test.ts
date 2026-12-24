import { describe, expect, it } from 'vitest';
import { capShares } from './stock-location-strategy';

describe('capShares', () => {
  it('never allocates more than ordered', () => {
    expect(
      capShares(
        [
          { location: 'shop', quantity: 2 },
          { location: 'storeroom', quantity: 4 },
        ],
        4,
      ),
    ).toEqual([
      { location: 'shop', quantity: 2 },
      { location: 'storeroom', quantity: 2 },
    ]);
    expect(
      capShares(
        [
          { location: 'shop', quantity: 4 },
          { location: 'x', quantity: 1 },
        ],
        4,
      ),
    ).toEqual([{ location: 'shop', quantity: 4 }]);
    expect(capShares([{ location: 'shop', quantity: 1 }], 3)).toEqual([
      { location: 'shop', quantity: 1 },
    ]);
  });
});
