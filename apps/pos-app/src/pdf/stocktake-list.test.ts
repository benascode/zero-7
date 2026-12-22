import { describe, expect, it } from 'vitest';
import type { Stocktake, StocktakeLine } from '../api/stock';
import { LOCALES } from '@zero7/shared';
import { translate } from '../translate';
import { textWidth, winAnsi } from './pdf';
import {
  HEADING_SIZE,
  HEADINGS,
  listRows,
  stocktakeCsv,
  stocktakePdf,
  totals,
} from './stocktake-list';

const line = (over: Partial<StocktakeLine>): StocktakeLine => ({
  variantId: '1',
  sku: '2900000000018',
  location: 'shop',
  expected: 10,
  counted: 7,
  difference: -3,
  averageCost: 500,
  value: -1500,
  ...over,
});

const stocktake: Stocktake = {
  id: 'st-1',
  reference: 'Inventur 31.12.2026',
  kind: 'full',
  status: 'closed',
  openedAt: '2026-12-31T08:00:00Z',
  closedAt: '2026-12-31T17:30:00Z',
  lines: [
    line({
      variantId: '2',
      sku: '=HYPERLINK("x")',
      location: 'storeroom',
      averageCost: null,
      value: null,
    }),
    line({}),
    line({
      variantId: '3',
      sku: '2900000000032',
      expected: 2,
      counted: null,
      difference: null,
      value: null,
    }),
  ],
};
const names = new Map([
  ['1', { name: 'Winterjacke', detail: '104' }],
  ['2', { name: 'Body', detail: '' }],
]);

describe('stocktake list', () => {
  it('sorts by location and name and totals per location', () => {
    const rows = listRows(stocktake, names);
    expect(rows.map((r) => [r.line.location, r.name])).toEqual([
      ['shop', '(unbekannter Artikel)'],
      ['shop', 'Winterjacke · 104'],
      ['storeroom', 'Body'],
    ]);
    expect(rows[1]!.stockValue).toBe(3500);
    expect(totals(rows)).toEqual([
      { location: 'shop', counted: 7, stockValue: 3500, differenceValue: -1500, withoutCost: 0 },
      { location: 'storeroom', counted: 7, stockValue: 0, differenceValue: 0, withoutCost: 1 },
    ]);
  });

  it('writes CSV for spreadsheets with formulas defused', () => {
    const csv = stocktakeCsv(stocktake, names);
    expect(csv.startsWith('﻿"code";"artikel"')).toBe(true);
    expect(csv).toContain(
      '"2900000000018";"Winterjacke · 104";"Laden";"10";"7";"-3";"5";"35";"-15";""',
    );
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
    expect(csv).toContain('"ja"\r\n');
  });

  it('leaves out values for staff without purchase prices', () => {
    const redacted = {
      ...stocktake,
      lines: stocktake.lines.map((l) => ({ ...l, averageCost: null, value: null })),
    };
    expect(stocktakeCsv(redacted, names).split('\r\n')[0]).toBe(
      '﻿"code";"artikel";"ort";"soll";"ist";"differenz"',
    );
    expect(String.fromCharCode(...stocktakePdf(redacted, names))).not.toContain('(Lagerwert)');
  });

  it('prints title, totals and page numbers', () => {
    const pdf = String.fromCharCode(...stocktakePdf(stocktake, names));
    expect(pdf).toContain('(Vollinventur Inventur 31.12.2026) Tj');
    expect(pdf).toContain('(Total Laden) Tj');
    expect(pdf).toContain('(Seite 1 von 1) Tj');
    expect(pdf).toContain('kein EP *');
  });

  it('prints French texts and digit groups the font can show', () => {
    const big = { ...stocktake, lines: [line({ counted: 2469, averageCost: 500 })] };
    const tr = (text: string, params?: Record<string, string | number>) =>
      translate('fr', text, params);
    const pdf = String.fromCharCode(...stocktakePdf(big, names, tr, 'fr-CH'));
    expect(pdf).toContain('(Inventaire complet Inventur 31.12.2026) Tj');
    expect(pdf).toContain('(Page 1 sur 1) Tj');
    // Digit groups as the runtime formats them ("12'345.00" or "12 345.00"), never a "?".
    expect(pdf).toMatch(/\(12(\\240|')345\.00\\240CHF\) Tj/);
  });

  it('maps the narrow spaces of fr-CH amounts to the non-breaking space', () => {
    expect(winAnsi('12\u202F345.00\u00A0CHF')).toBe('12\u00A0345.00\u00A0CHF');
    expect(textWidth('\u202F', 8)).toBe(textWidth(' ', 8));
  });

  for (const locale of LOCALES) {
    it(`fits the column headings in ${locale}`, () => {
      for (const h of HEADINGS) {
        const width = textWidth(translate(locale, h.text), HEADING_SIZE, true);
        expect(width, `${locale}: ${h.text}`).toBeLessThanOrEqual(h.to - h.from);
      }
    });
  }
});
