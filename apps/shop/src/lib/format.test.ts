import { describe, expect, it } from 'vitest';
import { chf, plainParagraphs, priceText } from './format';

describe('shop formatting', () => {
  it('shows CHF in the Swiss format of each language', () => {
    expect(chf(12990, 'de')).toMatch(/^CHF.129\.90$/);
    expect(priceText({ min: 1990, max: 2990 }, 'de', 'ab')).toMatch(/^ab CHF.19\.90$/);
    expect(priceText({ min: 1990, max: 1990 }, 'de', 'ab')).toMatch(/^CHF.19\.90$/);
  });

  it('turns rich text into plain paragraphs without markup', () => {
    expect(
      plainParagraphs(
        '<p>Warm &amp; weich<br>aus Wolle</p><p><img src=x onerror=alert(1)>Waschbar</p>',
      ),
    ).toEqual(['Warm & weich aus Wolle', 'Waschbar']);
    expect(plainParagraphs('')).toEqual([]);
  });
});
