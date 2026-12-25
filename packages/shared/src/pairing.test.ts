import { describe, expect, it } from 'vitest';
import { extractPairingCode, normalisePairingCode } from './pairing.js';

describe('pairing codes', () => {
  it('accepts codes typed in lower case or with separators', () => {
    expect(normalisePairingCode(' abcd-efgh 23 ')).toBe('ABCDEFGH23');
    expect(extractPairingCode(' abcd-efgh-23 ')).toBe('ABCDEFGH23');
  });

  it('finds the code in a pasted note of store management', () => {
    for (const register of ['Kasse 1', 'Hauptkasse', 'Mobil']) {
      expect(
        extractPairingCode(
          `Code für «${register}», gültig bis 14:35 Uhr\nABCDEFGH23\nAuf dem neuen Gerät anmelden`,
        ),
      ).toBe('ABCDEFGH23');
    }
    expect(extractPairingCode('the code is abcdefgh23, valid 15 minutes')).toBeUndefined();
    expect(extractPairingCode('the code is ABCDEFGH23')).toBe('ABCDEFGH23');
  });

  it('finds nothing in a text with none or two codes', () => {
    expect(extractPairingCode('ABCDEFGH23\nBCDEFGH234')).toBeUndefined();
    // Two code lines, one with spaces: no fallback to a single word.
    expect(extractPairingCode('ABCD EFGH 23\nBCDEFGH234')).toBeUndefined();
    expect(extractPairingCode('hello')).toBeUndefined();
    // 0, 1, I, L and O are never part of a code.
    expect(extractPairingCode('ABCDEFGH20')).toBeUndefined();
  });
});
