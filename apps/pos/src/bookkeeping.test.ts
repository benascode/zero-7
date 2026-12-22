import { describe, expect, it } from 'vitest';
import {
  correctionEntry,
  entriesCsv,
  sessionEntry,
  swissDate,
  type SessionTotals,
} from './bookkeeping.js';

const accounts = {
  cash: '1000',
  card: '1091',
  twint: '1092',
  revenue: '3200',
  rounding: '3809',
  cashDifference: '3810',
  refundsDue: '2000',
};

const totals: SessionTotals = {
  sessionId: '6d1f7f5e-0000-4000-8000-000000000001',
  register: 'Zentrale Kasse',
  closedAt: new Date('2026-12-22T22:30:00Z'),
  byPayment: { cash: 6985, card: 1990, twint: 0 },
  vat: [
    { rateBp: 260, grossRappen: 3980 },
    { rateBp: 810, grossRappen: 4994 },
  ],
  totalRappen: 8974,
  roundingRappen: 1,
  differenceRappen: 15,
  refundsDueRappen: 0,
};

describe('sessionEntry', () => {
  it('debits the money and credits revenue per VAT rate, rounding and difference', () => {
    const e = sessionEntry(totals, accounts);
    // 23:30 in Zurich: still the 22nd.
    expect(e.date).toBe('2026-12-22');
    expect(e.reference).toBe(`zero7 ${totals.sessionId}`);
    expect(e.lines.map((l) => [l.side, l.account, l.amountRappen, l.vatRateBp])).toEqual([
      ['debit', '1000', 7000, undefined],
      ['debit', '1091', 1990, undefined],
      ['credit', '3200', 4994, 810],
      ['credit', '3200', 3980, 260],
      ['credit', '3809', 1, undefined],
      ['credit', '3810', 15, undefined],
    ]);
  });

  it('turns sides of negative sums (more refunded than sold) and books untaxed revenue', () => {
    const e = sessionEntry(
      {
        ...totals,
        byPayment: { cash: 0, card: -1990, twint: 0 },
        vat: [],
        totalRappen: -1990,
        roundingRappen: 0,
        differenceRappen: -20,
      },
      accounts,
    );
    expect(e.lines.map((l) => [l.side, l.account, l.amountRappen])).toEqual([
      ['credit', '1000', 20],
      ['credit', '1091', 1990],
      ['debit', '3200', 1990],
      ['debit', '3810', 20],
    ]);
  });

  it('books a refused card refund as owed to the customer, not paid out', () => {
    // Sale 19.90 by card, its return refused by Stripe: revenue 0, the money stays.
    const e = sessionEntry(
      {
        ...totals,
        byPayment: { cash: 0, card: 1990, twint: 0 },
        vat: [],
        totalRappen: 0,
        roundingRappen: 0,
        differenceRappen: 0,
        refundsDueRappen: 1990,
      },
      accounts,
    );
    expect(e.lines.map((l) => [l.side, l.account, l.amountRappen])).toEqual([
      ['debit', '1091', 1990],
      ['credit', '2000', 1990],
    ]);
    expect(
      correctionEntry(
        {
          receiptId: 'r1',
          receiptNumber: '2026-000007',
          payment: 'twint',
          amountRappen: 500,
          createdAt: new Date('2026-12-23T08:00:00Z'),
        },
        accounts,
      ),
    ).toEqual({
      date: '2026-12-23',
      reference: 'zero7 refund r1',
      lines: [
        {
          side: 'debit',
          account: '1092',
          amountRappen: 500,
          text: 'Rückzahlung abgelehnt 2026-000007',
        },
        {
          side: 'credit',
          account: '2000',
          amountRappen: 500,
          text: 'Rückzahlung abgelehnt 2026-000007',
        },
      ],
    });
  });

  it('refuses an entry that does not balance', () => {
    expect(() => sessionEntry({ ...totals, totalRappen: 9000 }, accounts)).toThrow('debit');
  });
});

describe('entriesCsv', () => {
  it('writes one row per line with BOM, semicolons and neutralised formulas', () => {
    const csv = entriesCsv([
      {
        date: '2026-12-22',
        reference: 'zero7 x',
        lines: [{ side: 'debit', account: '1000', amountRappen: 7000, text: '=Kasse; "1"' }],
      },
    ]);
    expect(csv.startsWith('\uFEFFDatum;Referenz;Soll;Haben;Betrag;MWST;Text\r\n')).toBe(true);
    expect(csv).toContain(`2026-12-22;zero7 x;1000;;70.00;;"'=Kasse; ""1"""\r\n`);
  });

  it('formats the Swiss day', () => {
    expect(swissDate(new Date('2026-06-30T22:30:00Z'))).toBe('2026-07-01');
  });
});
