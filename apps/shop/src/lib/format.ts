import { formatChf, rappen } from '@zero7/shared';
import type { Price } from './catalog';

/** CHF in the shop's language (Swiss number format in every language). */
export function chf(amount: number, locale: string): string {
  return formatChf(rappen(amount), `${locale}-CH`);
}

export function priceText(price: Price, locale: string, from: string): string {
  if ('value' in price) return chf(price.value, locale);
  return price.min === price.max ? chf(price.min, locale) : `${from} ${chf(price.min, locale)}`;
}

/**
 * Product descriptions come from the dashboard's rich text editor. The shop shows them as
 * plain paragraphs: no HTML from the database reaches the page.
 */
export function plainParagraphs(html: string): string[] {
  const entities = new Map([
    ['&amp;', '&'],
    ['&lt;', '<'],
    ['&gt;', '>'],
    ['&quot;', '"'],
    ['&#39;', "'"],
    ['&nbsp;', ' '],
  ]);

  return html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, '\n\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => entities.get(m) ?? m)
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}
