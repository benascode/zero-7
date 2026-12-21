import { describe, expect, it } from 'vitest';
import { acceptRead, readFrame } from './camera';

describe('camera reads', () => {
  it('accepts valid codes once per pause', () => {
    expect(acceptRead(null, '2900000000018', 0)).toBe(true);
    expect(acceptRead(null, '2900000000019', 0)).toBe(false);
    const last = { code: '2900000000018', at: 1000 };
    expect(acceptRead(last, '2900000000018', 2000)).toBe(false);
    expect(acceptRead(last, '2900000000018', 2600)).toBe(true);
    expect(acceptRead(last, '2900000000025', 1100)).toBe(true);
  });
});

describe('readFrame', () => {
  it('counts a code that stays in view once, and again after it was out of view', () => {
    const seen = new Map<string, number>();
    const accepted: number[] = [];
    for (let t = 0; t <= 5000; t += 120) {
      if (readFrame(seen, ['2900000000018'], t)) accepted.push(t);
    }
    expect(accepted).toEqual([0]);
    expect(readFrame(seen, [], 5100)).toBeNull();
    expect(readFrame(seen, ['2900000000018'], 4920 + 1500)).toBe('2900000000018');
  });

  it('counts two codes in view once each, not alternating', () => {
    const seen = new Map<string, number>();
    const accepted: string[] = [];
    for (let t = 0; t < 8 * 120; t += 120) {
      const a = readFrame(seen, ['2900000000018', '2900000000025'], t);
      if (a) accepted.push(a);
    }
    expect(accepted).toEqual(['2900000000018', '2900000000025']);
  });
  it('counts both of two known codes when they come back together', () => {
    const seen = new Map<string, number>();
    const [a, b] = ['2900000000018', '2900000000025'];
    expect(readFrame(seen, [a], 0)).toBe(a);
    expect(readFrame(seen, [b], 100)).toBe(b);
    // Both out of view for longer than the pause, then back in one picture.
    expect(readFrame(seen, [a, b], 5000)).toBe(a);
    expect(readFrame(seen, [a, b], 5080)).toBe(b);
    expect(readFrame(seen, [a, b], 5160)).toBeNull();
  });
  it('treats UPC-A and its EAN-13 spelling as one code', () => {
    const seen = new Map<string, number>();
    expect(readFrame(seen, ['036000291452'], 0)).toBe('036000291452');
    expect(readFrame(seen, ['0036000291452'], 120)).toBeNull();
  });
});
