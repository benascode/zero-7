import { describe, expect, it } from 'vitest';
import {
  canonicalGtin,
  equivalentGtins,
  gtinCheckDigit,
  INTERNAL_GTIN_MAX_SEQUENCE,
  internalGtin,
  isInternalGtin,
  isValidGtin,
} from './gtin.js';

describe('isValidGtin', () => {
  it.each(['4006381333931', '7610200423412', '96385074', '036000291452', '10614141000415'])(
    'accepts %s',
    (code) => {
      expect(isValidGtin(code)).toBe(true);
    },
  );

  it.each(['4006381333932', '123', '40063813339311', 'ABCDEFGH', ''])('rejects %s', (code) => {
    expect(isValidGtin(code)).toBe(false);
  });
});

describe('gtinCheckDigit', () => {
  it('computes the check digit', () => {
    expect(gtinCheckDigit('400638133393')).toBe(1);
    expect(gtinCheckDigit('9638507')).toBe(4);
  });

  it('rejects non-digits', () => {
    expect(() => gtinCheckDigit('12a')).toThrow(RangeError);
  });
});

describe('internalGtin', () => {
  it('creates valid, unique EAN-13 in the in-store range', () => {
    expect(internalGtin(1)).toBe('2100000000012');
    expect(internalGtin(2)).toBe('2100000000029');
    for (const seq of [1, 42, 4999, INTERNAL_GTIN_MAX_SEQUENCE]) {
      const code = internalGtin(seq);
      expect(code).toHaveLength(13);
      expect(isValidGtin(code)).toBe(true);
      expect(isInternalGtin(code)).toBe(true);
    }
  });

  it('rejects invalid sequence numbers', () => {
    expect(() => internalGtin(0)).toThrow(RangeError);
    expect(() => internalGtin(1.5)).toThrow(RangeError);
    expect(() => internalGtin(INTERNAL_GTIN_MAX_SEQUENCE + 1)).toThrow(RangeError);
  });

  it('does not take manufacturer codes for own codes', () => {
    expect(isInternalGtin('4006381333931')).toBe(false);
  });
});

describe('equivalentGtins', () => {
  it('treats UPC-A and EAN-13 with a leading zero as the same code', () => {
    expect(equivalentGtins('036000291452')).toEqual([
      '036000291452',
      '0036000291452',
      '00036000291452',
    ]);
    expect(equivalentGtins('0036000291452')).toEqual(equivalentGtins('036000291452'));
  });

  it('does not shorten an EAN-13 without a leading zero', () => {
    expect(equivalentGtins('4006381333931')).toEqual(['4006381333931', '04006381333931']);
  });

  it('lists all longer spellings of an EAN-8', () => {
    expect(equivalentGtins('96385074')).toEqual([
      '96385074',
      '000096385074',
      '0000096385074',
      '00000096385074',
    ]);
  });

  it('returns only valid codes and nothing for invalid input', () => {
    for (const code of ['036000291452', '4006381333931', '96385074', '10614141000415']) {
      expect(equivalentGtins(code)).toContain(code);
      expect(equivalentGtins(code).every(isValidGtin)).toBe(true);
    }
    expect(equivalentGtins('4006381333932')).toEqual([]);
    expect(equivalentGtins('abc')).toEqual([]);
  });
});

describe('canonicalGtin', () => {
  it('stores UPC-A as EAN-13 and keeps EAN-8, EAN-13 and GTIN-14', () => {
    expect(canonicalGtin('036000291452')).toBe('0036000291452');
    expect(canonicalGtin('0036000291452')).toBe('0036000291452');
    expect(canonicalGtin('00036000291452')).toBe('0036000291452');
    expect(canonicalGtin('4006381333931')).toBe('4006381333931');
    expect(canonicalGtin('96385074')).toBe('96385074');
    expect(canonicalGtin('10614141000415')).toBe('10614141000415');
  });

  it('is the same for all spellings of a code', () => {
    for (const code of ['036000291452', '96385074', '4006381333931']) {
      expect(new Set(equivalentGtins(code).map(canonicalGtin)).size).toBe(1);
    }
  });

  it('rejects invalid codes', () => {
    expect(() => canonicalGtin('4006381333932')).toThrow(RangeError);
  });
});
