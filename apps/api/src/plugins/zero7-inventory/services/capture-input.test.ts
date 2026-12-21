import { UserInputError } from '@vendure/core';
import { describe, expect, it } from 'vitest';
import { normalizeCaptureInput, optionCode, optionKey } from './capture-input';

const base = { gtin: '4006381333931', price: 2990 };

describe('normalizeCaptureInput', () => {
  it('accepts a new product with the required fields and tidies texts', () => {
    expect(
      normalizeCaptureInput({
        ...base,
        gtin: ' 4006381333931 ',
        name: '  Body   langarm ',
        categoryId: 3,
        size: ' 62 ',
        color: '',
      }),
    ).toEqual({
      gtin: '4006381333931',
      price: 2990,
      name: 'Body langarm',
      categoryId: 3,
      facetValueIds: [],
      size: '62',
    });
  });

  it('stores a UPC-A as EAN-13 with a leading zero', () => {
    expect(normalizeCaptureInput({ ...base, gtin: '036000291452', productId: 7 }).gtin).toBe(
      '0036000291452',
    );
  });

  it('omits the barcode when none is given (an own code follows)', () => {
    for (const gtin of [undefined, null, '', '  ']) {
      expect(normalizeCaptureInput({ price: 500, gtin, productId: 7 })).not.toHaveProperty('gtin');
    }
  });

  it('accepts another variant of an existing product', () => {
    expect(normalizeCaptureInput({ ...base, productId: 7, size: '68' })).toEqual({
      ...base,
      productId: 7,
      facetValueIds: [],
      size: '68',
    });
  });

  it.each([
    ['ungültiger Code', { ...base, gtin: '4006381333932', name: 'A', categoryId: 1 }],
    ['Preis 0', { ...base, price: 0, name: 'A', categoryId: 1 }],
    ['Preis mit Kommastellen', { ...base, price: 19.9, name: 'A', categoryId: 1 }],
    ['Name fehlt', { ...base, name: '  ', categoryId: 1 }],
    ['Kategorie fehlt', { ...base, name: 'A' }],
    ['Name zu lang', { ...base, name: 'A'.repeat(201), categoryId: 1 }],
    ['Grösse zu lang', { ...base, name: 'A', categoryId: 1, size: '6'.repeat(41) }],
    ['Farbe ohne Buchstaben oder Ziffern', { ...base, name: 'A', categoryId: 1, color: '+' }],
    ['Artikeldaten bei bestehendem Artikel', { ...base, productId: 7, name: 'Anderer Name' }],
    ['Merkmale bei bestehendem Artikel', { ...base, productId: 7, facetValueIds: [4] }],
  ])('lehnt ab: %s', (_label, input) => {
    expect(() => normalizeCaptureInput(input)).toThrow(UserInputError);
  });
});

describe('optionCode', () => {
  it('builds a stable code from the name', () => {
    expect(optionCode('Gr. 62/68')).toBe('gr-62-68');
    expect(optionCode('Hellblau')).toBe(optionCode(' hellblau '));
    expect(optionCode('Grün')).toBe('grun');
  });
});

describe('optionKey', () => {
  it('treats only case and whitespace as equal', () => {
    expect(optionKey(' Blau ')).toBe(optionKey('blau'));
    expect(optionKey('62/68')).not.toBe(optionKey('62-68'));
  });
});
