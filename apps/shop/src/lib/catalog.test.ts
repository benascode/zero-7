import { describe, expect, it } from 'vitest';
import { categoryOf } from './catalog';

describe('categoryOf', () => {
  it('takes the first known value of the category facet', () => {
    expect(
      categoryOf([
        { facet: 'brand', code: 'shoes' },
        { facet: 'category', code: 'unknown' },
        { facet: 'category', code: 'toys' },
      ]),
    ).toBe('toys');
  });

  it('is null without a category', () => {
    expect(categoryOf([{ facet: 'age-group', code: 'a1' }])).toBeNull();
  });
});
