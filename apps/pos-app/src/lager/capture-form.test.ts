import { describe, expect, it } from 'vitest';
import type { ProductHit } from '../api/inventory';
import { buildCaptureInput, emptyCaptureForm, requiredOptions } from './capture-form';

const body: ProductHit = {
  id: '7',
  name: 'Body langarm',
  optionGroups: [
    { code: 'size', name: 'Grösse' },
    { code: 'body-color', name: 'Farbe' },
  ],
};
const rattle: ProductHit = { id: '8', name: 'Rassel', optionGroups: [] };

const filled = {
  ...emptyCaptureForm('4006381333931', '1'),
  name: '  Body   langarm ',
  categoryId: '3',
  price: '29.90',
};

describe('buildCaptureInput', () => {
  it('builds the input for a new product, price in Rappen', () => {
    expect(buildCaptureInput({ ...filled, size: ' 62 ' })).toEqual({
      ok: true,
      input: {
        gtin: '4006381333931',
        price: 2990,
        taxCategoryId: '1',
        name: 'Body langarm',
        categoryId: '3',
        size: '62',
      },
    });
  });

  it('omits the barcode when none is captured (own code)', () => {
    const result = buildCaptureInput({ ...filled, gtin: '' });
    expect(result.ok && 'gtin' in result.input).toBe(false);
  });

  it('reports missing required fields per field', () => {
    const result = buildCaptureInput({ ...emptyCaptureForm('4006381333932', '1'), price: 'abc' });
    expect(result).toEqual({
      ok: false,
      errors: {
        gtin: 'Ungültiger Strichcode',
        price: 'Preis in Franken, z. B. 29.90',
        name: 'Name fehlt',
        categoryId: 'Kategorie wählen',
      },
    });
  });

  it.each(['0', '-5', '', '12.345'])('lehnt den Preis «%s» ab', (price) => {
    const result = buildCaptureInput({ ...filled, price });
    expect(result.ok).toBe(false);
  });

  it("requires the product's options for another variant", () => {
    const form = { ...filled, mode: 'existing' as const, product: body, size: '68' };
    expect(buildCaptureInput(form)).toEqual({ ok: false, errors: { color: 'Farbe fehlt' } });
    expect(buildCaptureInput({ ...form, color: 'Blau' })).toEqual({
      ok: true,
      input: {
        gtin: '4006381333931',
        price: 2990,
        taxCategoryId: '1',
        productId: '7',
        size: '68',
        color: 'Blau',
      },
    });
  });

  it('sends no option the chosen product does not have', () => {
    const sizeOnly: ProductHit = { ...body, optionGroups: [{ code: 'size', name: 'Grösse' }] };
    const result = buildCaptureInput({
      ...filled,
      mode: 'existing',
      product: sizeOnly,
      size: '68',
      color: 'Blau',
    });
    expect(result.ok && result.input).toMatchObject({ productId: '7', size: '68' });
    expect(result.ok && 'color' in result.input).toBe(false);
  });

  it('rejects products without size/colour for further variants', () => {
    const result = buildCaptureInput({ ...filled, mode: 'existing', product: rattle });
    expect(result.ok).toBe(false);
    expect(buildCaptureInput({ ...filled, mode: 'existing', product: null })).toMatchObject({
      errors: { product: 'Artikel wählen' },
    });
  });
});

describe('requiredOptions', () => {
  it('recognises size and colour by the option group code', () => {
    expect(requiredOptions(body)).toEqual({ size: true, color: true });
    expect(requiredOptions(rattle)).toEqual({ size: false, color: false });
    expect(requiredOptions(null)).toEqual({ size: false, color: false });
  });
});
