import { describe, expect, it } from 'vitest';
import { emptyBuffer, feed, isValidGtin, type ScanBuffer } from './scanner';

function type(keys: string[], gap: number): string | undefined {
  let buffer: ScanBuffer = emptyBuffer();
  let t = 1000;
  let code: string | undefined;
  for (const k of keys) {
    const r = feed(buffer, k, t);
    buffer = r.buffer;
    code = r.code ?? code;
    t += gap;
  }
  return code;
}

describe('Scanner-Parser', () => {
  it('erkennt schnelle Eingabe mit Enter als Scan', () => {
    expect(type([...'7610000000002', 'Enter'], 10)).toBe('7610000000002');
  });

  it('ignoriert langsames Tippen eines Menschen', () => {
    expect(type([...'7610000000002', 'Enter'], 200)).toBeUndefined();
  });

  it('ignoriert zu kurze Codes', () => {
    expect(type([...'123', 'Enter'], 10)).toBeUndefined();
  });
});

describe('isValidGtin', () => {
  it.each(['4006381333931', '96385074', '036000291452'])('%s ist gültig', (c) => {
    expect(isValidGtin(c)).toBe(true);
  });
  it.each(['4006381333932', 'abc', '123'])('%s ist ungültig', (c) => {
    expect(isValidGtin(c)).toBe(false);
  });
});
