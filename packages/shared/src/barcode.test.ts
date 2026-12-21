import { describe, expect, it } from 'vitest';
import { eanBarcode } from './barcode.js';

describe('eanBarcode', () => {
  it('encodes EAN-13 with guards and parity', () => {
    // 4006381333931: reference pattern from the GS1 encoding tables.
    const b = eanBarcode('4006381333931');
    expect(b.modules).toHaveLength(95);
    expect(b.modules.slice(0, 3)).toBe('101');
    expect(b.modules.slice(45, 50)).toBe('01010');
    // First digit 4 → parity LGLLGG; second digit 0 in L, third 0 in G.
    expect(b.modules.slice(3, 10)).toBe('0001101');
    expect(b.modules.slice(10, 17)).toBe('0100111');
    expect(b.modules.slice(-10)).toBe('1100110101'); // check digit 1 in R, end guard
    expect(b.guards).toEqual([0, 1, 2, 45, 46, 47, 48, 49, 92, 93, 94]);
  });

  it('prints UPC-A as EAN-13 and encodes EAN-8', () => {
    expect(eanBarcode('036000291452').digits).toBe('0036000291452');
    const ean8 = eanBarcode('96385074');
    expect(ean8.modules).toHaveLength(67);
    expect(ean8.guards).toEqual([0, 1, 2, 31, 32, 33, 34, 35, 64, 65, 66]);
  });

  it('refuses invalid codes and GTIN-14', () => {
    expect(() => eanBarcode('4006381333932')).toThrow(RangeError);
    expect(() => eanBarcode('14006381333938')).toThrow(RangeError);
  });
});
