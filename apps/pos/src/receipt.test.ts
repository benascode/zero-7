import { describe, expect, it } from 'vitest';
import { percentToBp, receiptTotals, ReceiptRuleError, type PricedLine } from './receipt.js';

const body: PricedLine = {
  variantId: '12',
  sku: 'B-100',
  name: 'Body',
  quantity: 2,
  unitPriceRappen: 2495,
  vatRateBp: 810,
};
const book: PricedLine = {
  ...body,
  variantId: '30',
  sku: 'BK-1',
  quantity: 1,
  unitPriceRappen: 1990,
  vatRateBp: 260,
};
const central = { cashDrawer: true };
const mobile = { cashDrawer: false };

describe('receiptTotals', () => {
  it('rounds cash to 5 Rappen at the central register', () => {
    const t = receiptTotals([body], 'cash', central);
    expect(t).toMatchObject({ totalRappen: 4990, payableRappen: 4990, roundingRappen: 0 });
    const odd = receiptTotals([{ ...body, quantity: 1, unitPriceRappen: 1997 }], 'cash', central);
    expect(odd).toMatchObject({ totalRappen: 1997, payableRappen: 1995, roundingRappen: -2 });
  });

  it('never rounds card or TWINT payments', () => {
    const t = receiptTotals([{ ...body, quantity: 1, unitPriceRappen: 1997 }], 'card', mobile);
    expect(t).toMatchObject({ totalRappen: 1997, payableRappen: 1997, roundingRappen: 0 });
  });

  it('rejects cash at a mobile register (spec A2)', () => {
    expect(() => receiptTotals([body], 'cash', mobile)).toThrow(ReceiptRuleError);
  });

  it('splits VAT per rate on the gross total of each rate, highest rate first', () => {
    const t = receiptTotals([book, body], 'twint', mobile);
    expect(t.vat).toEqual([
      { rateBp: 810, grossRappen: 4990, vatRappen: 374 }, // 4990 * 810 / 10810
      { rateBp: 260, grossRappen: 1990, vatRappen: 50 }, // 1990 * 260 / 10260
    ]);
    expect(t.totalRappen).toBe(6980);
  });

  it('rejects empty receipts and invalid quantities', () => {
    expect(() => receiptTotals([], 'card', mobile)).toThrow(ReceiptRuleError);
    expect(() => receiptTotals([{ ...body, quantity: 0 }], 'card', mobile)).toThrow(
      ReceiptRuleError,
    );
    expect(() => receiptTotals([{ ...body, quantity: 1.5 }], 'card', mobile)).toThrow(
      ReceiptRuleError,
    );
  });

  it('converts Vendure percent rates to basis points', () => {
    expect([8.1, 2.6, 3.8, 0].map(percentToBp)).toEqual([810, 260, 380, 0]);
  });
});
