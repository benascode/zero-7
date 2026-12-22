import { receiptDocument as schema } from '@zero7/contracts';
import { describe, expect, it } from 'vitest';
import type { Receipt } from './pos.service.js';
import { receiptDocument } from './receipt-document.js';
import { receiptTotals, refundTotals } from './receipt.js';

const lines = [
  {
    variantId: '12',
    sku: 'B-100',
    name: 'Body',
    quantity: 2,
    unitPriceRappen: 2495,
    vatRateBp: 810,
  },
  {
    variantId: '30',
    sku: 'BK-1',
    name: 'Buch',
    quantity: 1,
    unitPriceRappen: 1990,
    vatRateBp: 260,
  },
];
const store = {
  name: 'zero-7 GmbH',
  address: 'Beispielweg 1, 8000 Zürich',
  uid: 'CHE-123.456.789 MWST',
};

function sale(): Receipt {
  const { lines: booked, ...totals } = receiptTotals(
    [{ ...lines[0]!, discount: { kind: 'percent', basisPoints: 1000 } }, lines[1]!],
    'cash',
    { cashDrawer: true },
  );
  return {
    id: 'r1',
    number: '2026-000001',
    kind: 'sale',
    sessionId: 's1',
    payment: 'cash',
    ...totals,
    lines: booked,
    reason: 'Treuerabatt',
    createdBy: 'u1',
    createdAt: '2026-12-22T10:00:00.000Z',
  };
}

describe('receipt document', () => {
  it('lists the seller, lines with VAT codes, discounts and the VAT summary', () => {
    const doc = receiptDocument(sale(), store, { register: 'Zentrale Kasse' });
    expect(schema.parse(doc)).toEqual(doc);
    expect(doc.store).toEqual(store);
    expect(doc.lines).toEqual([
      expect.objectContaining({
        name: 'Body',
        grossRappen: 4990,
        discountRappen: 499,
        netRappen: 4491,
        vatCode: 'A',
      }),
      expect.objectContaining({
        name: 'Buch',
        grossRappen: 1990,
        discountRappen: 0,
        netRappen: 1990,
        vatCode: 'B',
      }),
    ]);
    expect(doc.vat.map((v) => [v.code, v.rateBp])).toEqual([
      ['A', 810],
      ['B', 260],
    ]);
    expect(doc).toMatchObject({ totalRappen: 6481, payableRappen: 6480, discountRappen: 499 });
  });

  it('prints counter-receipts with negative amounts and the original number', () => {
    const unit = { ...lines[1]!, netRappen: 1990 };
    const totals = refundTotals([unit], 'card');
    const doc = receiptDocument(
      {
        ...sale(),
        number: '2026-000002',
        kind: 'return',
        payment: 'card',
        ...totals,
        lines: [unit],
        refersTo: 'r1',
      },
      { name: 'zero-7' },
      { originalNumber: '2026-000001' },
    );
    expect(schema.parse(doc)).toEqual(doc);
    expect(doc).toMatchObject({
      kind: 'return',
      originalNumber: '2026-000001',
      totalRappen: -1990,
    });
    expect(doc.lines[0]).toMatchObject({ grossRappen: -1990, discountRappen: 0, netRappen: -1990 });
    expect(doc.store).toEqual({ name: 'zero-7' });
    // Not registered for VAT (no MWST number): no VAT on the receipt.
    expect(doc.vat).toEqual([]);
    expect(doc.lines[0]?.vatCode).toBe('');
  });

  it('cuts long product names to the contract limit', () => {
    const r = sale();
    const doc = receiptDocument(
      { ...r, lines: r.lines.map((l) => ({ ...l, name: 'x'.repeat(250) })) },
      store,
    );
    expect(schema.parse(doc).lines[0]!.name.length).toBeLessThanOrEqual(200);
  });
});
