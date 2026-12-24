import { describe, expect, it } from 'vitest';
import { rappen } from './money.js';
import { movingAverageCost, stockValue } from './stock-cost.js';

describe('movingAverageCost', () => {
  it('takes the purchase price on the first receipt', () => {
    expect(movingAverageCost(0, null, 10, rappen(2000))).toBe(2000);
  });

  it('weights the mean by quantity', () => {
    // 10 pieces at 20.00 + 30 pieces at 24.00 = 920.00 / 40 = 23.00
    expect(movingAverageCost(10, rappen(2000), 30, rappen(2400))).toBe(2300);
  });

  it('rounds half-up to whole Rappen', () => {
    // (2 × 1000 + 1 × 1001) / 3 = 1000.33…
    expect(movingAverageCost(2, rappen(1000), 1, rappen(1001))).toBe(1000);
    // (1 × 1000 + 1 × 1001) / 2 = 1000.5
    expect(movingAverageCost(1, rappen(1000), 1, rappen(1001))).toBe(1001);
  });

  it('takes the new purchase price at zero or negative stock', () => {
    expect(movingAverageCost(0, rappen(2000), 5, rappen(2600))).toBe(2600);
    expect(movingAverageCost(-3, rappen(2000), 5, rappen(2600))).toBe(2600);
  });

  it('rejects invalid input', () => {
    expect(() => movingAverageCost(1, rappen(100), 0, rappen(100))).toThrow(RangeError);
    expect(() => movingAverageCost(1.5, rappen(100), 1, rappen(100))).toThrow(RangeError);
    expect(() => movingAverageCost(1, rappen(100), 1, rappen(-1))).toThrow(RangeError);
  });
});

describe('stockValue', () => {
  it('multiplies stock and average price', () => {
    expect(stockValue(4, rappen(2300))).toBe(9200);
  });

  it('counts negative stock as 0 and missing prices as unknown', () => {
    expect(stockValue(-2, rappen(2300))).toBe(0);
    expect(stockValue(4, null)).toBeNull();
  });
});
