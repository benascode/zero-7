import { describe, expect, it } from 'vitest';
import { createEvent, parseEvent } from './envelope.js';
import { streams } from './streams.js';

const placed = {
  orderCode: 'Z7-1001',
  channel: 'web' as const,
  lines: [{ sku: 'B-100', variantId: '12', quantity: 2, unitPriceRappen: 2490 }],
  totalRappen: 4980,
  customer: { email: 'kunde@example.ch' },
};

describe('createEvent', () => {
  it('creates a versioned envelope with defaults applied', () => {
    const e = createEvent(
      'commerce.order.placed',
      'commerce',
      placed,
      new Date('2027-01-01T00:00:00Z'),
    );
    expect(e.version).toBe(1);
    expect(e.occurredAt).toBe('2027-01-01T00:00:00.000Z');
    expect(e.data.customer?.locale).toBe('de');
    expect(e.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects invalid payloads and foreign event types', () => {
    expect(() =>
      createEvent('commerce.order.placed', 'commerce', { ...placed, totalRappen: 49.8 }),
    ).toThrow();
    expect(() => createEvent('commerce.order.placed', 'pos', placed)).toThrow(/must not publish/);
  });

  it('rejects lines whose located units exceed the line quantity', () => {
    const line = { sku: 'B-100', variantId: '12', quantity: 3 };
    const over = [
      { location: 'shop' as const, quantity: 2 },
      { location: 'storeroom' as const, quantity: 2 },
    ];
    expect(() =>
      createEvent('commerce.order.modified', 'commerce', {
        orderCode: 'Z7-1001',
        lines: [{ ...line, locations: over }],
      }),
    ).toThrow(/exceed/);
    expect(() =>
      createEvent('commerce.order.placed', 'commerce', {
        ...placed,
        lines: [{ ...placed.lines[0]!, locations: over }],
      }),
    ).toThrow(/exceed/);
  });
});

describe('parseEvent', () => {
  it('round-trips through JSON', () => {
    const e = createEvent('commerce.order.placed', 'commerce', placed);
    const r = parseEvent(JSON.parse(JSON.stringify(e)));
    expect(r).toEqual({ ok: true, event: e });
  });

  it('reports unknown types and versions so consumers can skip them', () => {
    const e = createEvent('commerce.order.placed', 'commerce', placed);
    expect(parseEvent({ ...e, type: 'commerce.order.shipped' })).toMatchObject({
      ok: false,
      reason: 'unknown-type',
    });
    expect(parseEvent({ ...e, version: 2 })).toMatchObject({
      ok: false,
      reason: 'unknown-version',
    });
  });

  it('rejects malformed envelopes, payloads and spoofed sources', () => {
    const e = createEvent('commerce.order.placed', 'commerce', placed);
    expect(parseEvent('nope')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(parseEvent({ ...e, id: 'x' })).toMatchObject({ ok: false, reason: 'invalid' });
    expect(parseEvent({ ...e, data: { ...e.data, lines: [] } })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
    expect(parseEvent({ ...e, source: 'pos' })).toMatchObject({ ok: false, reason: 'invalid' });
  });
});

describe('streams', () => {
  it('has one stream per producing service', () => {
    expect(streams.map((s) => s.name)).toEqual(['COMMERCE', 'INVENTORY', 'POS']);
    expect(streams[0]?.subjects).toEqual(['commerce.>']);
  });
});
