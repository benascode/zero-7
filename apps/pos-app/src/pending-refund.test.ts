import { describe, expect, it } from 'vitest';
import type { Refundable, RefundRequest } from './api/pos';
import {
  claimPendingRefund,
  clearPendingRefund,
  loadPendingRefund,
  savePendingRefund,
} from './pending-refund';
import { cashBack, returnAmount } from './Refunds';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const refund: RefundRequest = {
  id: '6f1c2a40-0000-4000-8000-000000000011',
  kind: 'return',
  sessionId: '6f1c2a40-0000-4000-8000-000000000002',
  originalNumber: '2026-000001',
  lines: [{ variantId: '12', quantity: 1 }],
  reason: 'Passt nicht',
  expectedTotalRappen: 1993,
  expectedPayableRappen: 1995,
};

describe('pending refund', () => {
  it('survives a reload, blocks a second refund and is removed once resolved', async () => {
    const storage = memory();
    expect(await claimPendingRefund('r1', refund, false, storage, undefined)).toBe(true);
    expect(loadPendingRefund('r1', storage)).toEqual(refund);
    // Another register (device paired again) is not blocked by it.
    expect(loadPendingRefund('r2', storage)).toBeNull();
    expect(savePendingRefund('r1', { ...refund, id: 'other' }, false, storage)).toBe(false);
    expect(savePendingRefund('r1', refund, true, storage)).toBe(true);
    clearPendingRefund('other', storage);
    expect(loadPendingRefund('r1', storage)?.id).toBe(refund.id);
    clearPendingRefund(refund.id, storage);
    expect(loadPendingRefund('r1', storage)).toBeNull();
    // A retry after another tab settled it is not sent again.
    expect(savePendingRefund('r1', refund, true, storage)).toBe(false);
  });

  it('ignores unreadable entries', () => {
    const storage = memory();
    storage.setItem('zero7.pos.pendingRefund', '{broken');
    expect(loadPendingRefund('r1', storage)).toBeNull();
  });
});

describe('return preview', () => {
  // Two units of CHF 19.93 paid in cash (CHF 39.85 after rounding).
  const sale: Refundable = {
    number: '2026-000001',
    payment: 'cash',
    createdAt: '2026-12-22T10:00:00Z',
    lines: [
      { variantId: '12', name: 'Body', quantity: 2, netRappen: 3986, left: 2, refundedRappen: 0 },
    ],
    stornoed: false,
    refunded: { totalRappen: 0, payableRappen: 0 },
  };

  it('rounds cash on everything refunded so far, like the pos service', () => {
    const first = returnAmount(sale, new Map([['12', 1]]));
    expect([first, cashBack(sale, first)]).toEqual([1993, 1995]);
    const after: Refundable = {
      ...sale,
      lines: [{ ...sale.lines[0]!, left: 1, refundedRappen: 1993 }],
      refunded: { totalRappen: 1993, payableRappen: 1995 },
    };
    const second = returnAmount(after, new Map([['12', 1]]));
    expect([second, cashBack(after, second)]).toEqual([1993, 1990]);
  });
});
