import { createEvent } from '@zero7/contracts';
import { formatChf, rappen } from '@zero7/shared';
import { describe, expect, it } from 'vitest';
import { mailFor } from './notification.service.js';
import { escapeHtml, orderConfirmation, reorderNotice } from './templates.js';

const placed = (overrides: Record<string, unknown> = {}) =>
  createEvent('commerce.order.placed', 'commerce', {
    orderCode: 'Z7-1001',
    channel: 'web',
    lines: [
      { sku: 'B-100', variantId: '12', quantity: 2, unitPriceRappen: 2490, name: 'Body <b>' },
    ],
    totalRappen: 5770,
    shippingRappen: 790,
    customer: { email: 'kunde@example.ch', firstName: 'Anna', locale: 'fr' },
    ...overrides,
  });

describe('order confirmation', () => {
  it('renders in the customer language with lines, shipping and total', () => {
    const mail = orderConfirmation(placed().data);
    expect(mail?.to).toBe('kunde@example.ch');
    expect(mail?.subject).toBe('Votre commande Z7-1001 chez zero-7');
    expect(mail?.text).toContain('Bonjour Anna');
    expect(mail?.text).toContain('2 × Body <b>');
    expect(mail?.text).toContain(`Livraison  ${formatChf(rappen(790), 'fr-CH')}`);
    expect(mail?.text).toContain(`Total TVA incluse: ${formatChf(rappen(5770), 'fr-CH')}`);
  });

  it('escapes all event text in the HTML part', () => {
    const mail = orderConfirmation(
      placed({
        orderCode: 'Z7-<script>',
        customer: { email: 'kunde@example.ch', firstName: '"><img src=x>', locale: 'de' },
      }).data,
    );
    expect(mail?.html).not.toMatch(/<script>|<img|<b>/);
    expect(mail?.html).toContain('Body &lt;b&gt;');
    expect(mail?.html).toContain('&quot;&gt;&lt;img src=x&gt;');
  });

  it('falls back to the SKU without a product name and to German without a locale', () => {
    const mail = orderConfirmation(
      placed({
        lines: [{ sku: 'B-100', variantId: '12', quantity: 1, unitPriceRappen: 990 }],
        customer: { email: 'kunde@example.ch' },
      }).data,
    );
    expect(mail?.text).toContain('Guten Tag\n');
    expect(mail?.text).toContain('1 × B-100');
  });

  it('sends nothing for till orders or orders without customer', () => {
    expect(orderConfirmation(placed({ channel: 'pos' }).data)).toBeUndefined();
    expect(orderConfirmation(placed({ customer: undefined }).data)).toBeUndefined();
  });
});

describe('reorder notice', () => {
  const event = createEvent('inventory.reorder.required', 'inventory', {
    sku: 'B-100',
    variantId: '12',
    onHand: 1,
    minimum: 5,
  });

  it('goes to the staff address, or nowhere without one', () => {
    expect(reorderNotice(event.data, 'lager@example.ch')?.subject).toBe(
      'Nachbestellen: B-100 (Bestand 1, Minimum 5)',
    );
    expect(reorderNotice(event.data, undefined)).toBeUndefined();
  });

  it('is selected by mailFor; other events send nothing', () => {
    expect(mailFor(event, { REORDER_EMAIL_TO: 'lager@example.ch' })?.kind).toBe('reorder-notice');
    expect(mailFor(placed(), { REORDER_EMAIL_TO: undefined })?.kind).toBe('order-confirmation');
    const cancelled = createEvent('commerce.order.cancelled', 'commerce', {
      orderCode: 'Z7-1',
      lines: [],
    });
    expect(mailFor(cancelled, { REORDER_EMAIL_TO: 'lager@example.ch' })).toBeUndefined();
  });
});

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });
});
