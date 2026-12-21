import { describe, expect, it } from 'vitest';
import type { VariantInfo } from '../api/stock';
import { addLabels, labelCount, MAX_LABELS } from './label-queue';

const info = (id: string, gtin: string | null): VariantInfo => ({
  id,
  sku: `S-${id}`,
  name: `Artikel ${id}`,
  detail: '104',
  priceWithTax: 1990,
  gtin,
});

describe('label queue', () => {
  it('adds copies, merges repeated variants and skips variants without a barcode', () => {
    const first = addLabels([], [info('1', '2900000000018')], new Map([['1', 2]]));
    const second = addLabels(
      first.queue,
      [info('1', '2900000000018'), info('2', null)],
      new Map([['1', 3]]),
    );
    expect(second.queue).toEqual([
      { id: '1', gtin: '2900000000018', name: 'Artikel 1', detail: '104', price: 1990, copies: 5 },
    ]);
    expect(second.skipped).toEqual(['Artikel 2 104']);
    // The original list is not changed (React state).
    expect(first.queue[0]!.copies).toBe(2);
  });

  it('caps the total', () => {
    const { queue } = addLabels(
      [],
      [info('1', '2900000000018'), info('2', '2900000000025')],
      new Map([
        ['1', MAX_LABELS - 1],
        ['2', 50],
      ]),
    );
    expect(labelCount(queue)).toBe(MAX_LABELS);
    expect(queue[1]!.copies).toBe(1);
  });
  it('counts the copies left out by the cap', () => {
    const full = addLabels([], [info('1', '2900000000018')], new Map([['1', MAX_LABELS - 1]]));
    const more = addLabels(full.queue, [info('2', '2900000000025')], new Map([['2', 10]]));
    expect(labelCount(more.queue)).toBe(MAX_LABELS);
    expect(more.omitted).toBe(9);
  });
});
