import { describe, expect, it } from 'vitest';
import { truncate } from './text.js';

describe('truncate', () => {
  it('never splits a surrogate pair', () => {
    expect(truncate(`${'a'.repeat(99)}😀`, 100)).toBe('a'.repeat(99));
    expect(truncate(`${'a'.repeat(98)}😀b`, 100)).toBe(`${'a'.repeat(98)}😀`);
    expect(truncate('kurz', 100)).toBe('kurz');
  });
});
