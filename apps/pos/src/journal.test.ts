import { describe, expect, it } from 'vitest';
import { canonicalJson, entryHash, GENESIS_HASH, verifyChain } from './journal.js';

describe('cash journal hash chain', () => {
  const build = () => {
    const entries: { seq: number; kind: 'receipt'; at: string; payload: unknown; hash: string }[] =
      [];
    let previous = GENESIS_HASH;
    for (let seq = 1; seq <= 3; seq++) {
      const e = {
        seq,
        kind: 'receipt' as const,
        at: `2026-12-15T10:0${seq}:00.000Z`,
        payload: { n: seq, total: 100 * seq },
      };
      previous = entryHash(previous, e);
      entries.push({ ...e, hash: previous });
    }
    return entries;
  };

  it('verifies an intact chain', () => {
    expect(verifyChain(build())).toBeUndefined();
  });

  it('detects a changed payload, a removed entry and a reordered payload key order safely', () => {
    const changed = build().map((e) => (e.seq === 2 ? { ...e, payload: { n: 2, total: 1 } } : e));
    expect(verifyChain(changed)).toBe(2);

    const removed = build();
    removed.splice(1, 1);
    expect(verifyChain(removed)).toBe(3);

    const reordered = build().map((e) =>
      e.seq === 1 ? { ...e, payload: { total: 100, n: 1 } } : e,
    );
    expect(verifyChain(reordered)).toBeUndefined();
  });

  it('serialises objects with sorted keys and without undefined values', () => {
    expect(canonicalJson({ b: 1, a: [{ d: undefined, c: 'x' }] })).toBe('{"a":[{"c":"x"}],"b":1}');
  });
});
