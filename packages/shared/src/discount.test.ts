import { describe, expect, it } from 'vitest';
import { applyDiscounts, DiscountError, exceedsDiscountLimit, refundAmount } from './discount.js';

describe('applyDiscounts', () => {
  it('leaves lines without discounts unchanged', () => {
    const r = applyDiscounts([{ grossRappen: 4990 }, { grossRappen: 1000 }]);
    expect(r).toMatchObject({ grossRappen: 5990, discountRappen: 0, totalRappen: 5990 });
  });

  it('applies a line percentage and amount, rounded to the Rappen', () => {
    const r = applyDiscounts([
      { grossRappen: 4990, discount: { kind: 'percent', basisPoints: 1000 } },
      { grossRappen: 2000, discount: { kind: 'amount', rappen: 500 } },
    ]);
    expect(r.lines.map((l) => l.lineDiscountRappen)).toEqual([499, 500]);
    expect(r.totalRappen).toBe(4491 + 1500);
  });

  it('spreads a receipt discount over the lines without losing a Rappen', () => {
    const r = applyDiscounts(
      [{ grossRappen: 1000 }, { grossRappen: 1000 }, { grossRappen: 1000 }],
      { kind: 'amount', rappen: 100 },
    );
    expect(r.lines.map((l) => l.receiptDiscountRappen)).toEqual([34, 33, 33]);
    expect(r.totalRappen).toBe(2900);
  });

  it('applies the receipt discount after the line discounts', () => {
    const r = applyDiscounts(
      [{ grossRappen: 10_000, discount: { kind: 'percent', basisPoints: 1000 } }],
      { kind: 'percent', basisPoints: 1000 },
    );
    expect(r.totalRappen).toBe(8100);
    expect(r.discountRappen).toBe(1900);
  });

  it('rejects discounts out of range', () => {
    expect(() =>
      applyDiscounts([{ grossRappen: 100, discount: { kind: 'amount', rappen: 101 } }]),
    ).toThrow(DiscountError);
    expect(() =>
      applyDiscounts([{ grossRappen: 100, discount: { kind: 'percent', basisPoints: 10_001 } }]),
    ).toThrow(DiscountError);
    expect(() => applyDiscounts([{ grossRappen: 100 }], { kind: 'amount', rappen: 0 })).toThrow(
      DiscountError,
    );
  });
});

describe('exceedsDiscountLimit', () => {
  const limit = 1000; // 10 %

  it('allows exactly the limit', () => {
    const r = applyDiscounts([
      { grossRappen: 5000, discount: { kind: 'percent', basisPoints: 1000 } },
    ]);
    expect(exceedsDiscountLimit(r, limit)).toBe(false);
  });

  it('catches a single line above the limit even if the receipt as a whole is below', () => {
    const r = applyDiscounts([
      { grossRappen: 1000, discount: { kind: 'percent', basisPoints: 2000 } },
      { grossRappen: 9000 },
    ]);
    expect(r.discountRappen * 10_000).toBeLessThan(limit * r.grossRappen);
    expect(exceedsDiscountLimit(r, limit)).toBe(true);
  });

  it('allows exactly the limit when the discount is rounded up', () => {
    const r = applyDiscounts([
      { grossRappen: 2497, discount: { kind: 'percent', basisPoints: 1000 } },
    ]);
    expect(r.discountRappen).toBe(250);
    expect(exceedsDiscountLimit(r, limit)).toBe(false);
  });

  it('allows exactly the limit spread over several lines', () => {
    const receipt = applyDiscounts([{ grossRappen: 1993 }, { grossRappen: 1993 }], {
      kind: 'percent',
      basisPoints: 1000,
    });
    expect(exceedsDiscountLimit(receipt, limit)).toBe(false);
    const lines = applyDiscounts([
      { grossRappen: 1995, discount: { kind: 'percent', basisPoints: 1000 } },
      { grossRappen: 1995, discount: { kind: 'percent', basisPoints: 1000 } },
    ]);
    expect(lines.discountRappen).toBe(400);
    expect(exceedsDiscountLimit(lines, limit)).toBe(false);
  });

  it('catches a discount clearly above the limit on one of many lines', () => {
    const r = applyDiscounts([
      { grossRappen: 1000, discount: { kind: 'amount', rappen: 102 } },
      { grossRappen: 1000 },
    ]);
    expect(exceedsDiscountLimit(r, limit)).toBe(true);
  });

  it('catches a receipt discount above the limit', () => {
    // 1 Rappen above 10 % is within the rounding tolerance, 2 are not.
    expect(
      exceedsDiscountLimit(
        applyDiscounts([{ grossRappen: 1000 }], { kind: 'amount', rappen: 101 }),
        limit,
      ),
    ).toBe(false);
    const r = applyDiscounts([{ grossRappen: 1000 }], { kind: 'amount', rappen: 102 });
    expect(exceedsDiscountLimit(r, limit)).toBe(true);
  });
});

describe('refundAmount', () => {
  const line = { quantity: 3, netRappen: 1000, refundedQuantity: 0, refundedRappen: 0 };

  it('refunds the share of all units so far and the exact rest with the last unit', () => {
    expect(refundAmount(line, 1)).toBe(333);
    expect(refundAmount({ ...line, refundedQuantity: 1, refundedRappen: 333 }, 1)).toBe(334);
    expect(refundAmount({ ...line, refundedQuantity: 2, refundedRappen: 667 }, 1)).toBe(333);
    expect(refundAmount(line, 3)).toBe(1000);
  });

  it('never refunds a negative amount and adds up over single returns', () => {
    const tiny = { quantity: 4, netRappen: 2, refundedQuantity: 0, refundedRappen: 0 };
    let refunded = 0;
    for (let i = 0; i < 4; i++) {
      const amount = refundAmount({ ...tiny, refundedQuantity: i, refundedRappen: refunded }, 1);
      expect(amount).toBeGreaterThanOrEqual(0);
      refunded += amount;
    }
    expect(refunded).toBe(2);
  });

  it('refuses more than is left', () => {
    expect(() => refundAmount({ ...line, refundedQuantity: 3, refundedRappen: 1000 }, 1)).toThrow(
      DiscountError,
    );
    expect(() => refundAmount(line, 0)).toThrow(DiscountError);
  });
});
