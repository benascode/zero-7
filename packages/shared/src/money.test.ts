import { describe, expect, it } from 'vitest';
import { formatChf, parseChf, rappen, roundTo5Rappen } from './money.js';
import { vatFromGross } from './vat.js';

describe('parseChf', () => {
  it.each([
    ['49.90', 4990],
    ['49.9', 4990],
    ['49,90', 4990],
    ['0.05', 5],
    ['120', 12000],
    ['-3.50', -350],
  ])('%s → %i Rappen', (input, expected) => {
    expect(parseChf(input)).toBe(expected);
  });

  it('lehnt ungültige Beträge ab', () => {
    expect(() => parseChf('12.345')).toThrow(RangeError);
    expect(() => parseChf('abc')).toThrow(RangeError);
  });
});

describe('rappen', () => {
  it('lehnt Kommazahlen ab', () => {
    expect(() => rappen(10.5)).toThrow(RangeError);
  });
});

describe('roundTo5Rappen', () => {
  it.each([
    [4990, 4990],
    [4991, 4990],
    [4992, 4990],
    [4993, 4995],
    [4997, 4995],
    [4998, 5000],
    [-4993, -4995],
    [0, 0],
  ])('%i → %i', (input, expected) => {
    expect(roundTo5Rappen(rappen(input))).toBe(expected);
  });
});

describe('formatChf', () => {
  it('formatiert als CHF', () => {
    expect(formatChf(rappen(4990))).toMatch(/CHF\s?49\.90/);
  });
});

describe('vatFromGross', () => {
  it('berechnet 8.1 % MWST aus Brutto', () => {
    // 108.10 brutto → 8.10 MWST
    expect(vatFromGross(rappen(10810), 'standard')).toBe(810);
  });
  it('berechnet 2.6 % MWST aus Brutto', () => {
    expect(vatFromGross(rappen(10260), 'reduced')).toBe(260);
  });
});
