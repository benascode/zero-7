/** Inventory against a real PostgreSQL; runs when ZERO7_IT_DATABASE_URL is set (CI). */
import { createEvent, type Envelope } from '@zero7/contracts';
import { handleOnce } from '@zero7/messaging';
import { migrate, pgDb } from '@zero7/service-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from './env.js';
import { movementsFor } from './event-handlers.js';
import { InventoryService } from './inventory.service.js';
import { migrations } from './migrations.js';
import { StocktakeService } from './stocktake.service.js';

const url = process.env.ZERO7_IT_DATABASE_URL;
const schema = `inventory_it_${process.pid}`;

describe.skipIf(!url)('inventory service (PostgreSQL)', () => {
  const pool = new pg.Pool({
    connectionString: url,
    options: `-c search_path=${schema}`,
  });
  const db = pgDb(pool);
  const service = new InventoryService(db, { DB_SCHEMA: schema } as Env);
  const stocktakes = new StocktakeService(db, service);

  beforeAll(async () => {
    expect(await migrate(db, migrations(schema), schema)).toEqual([
      '0001-stock',
      '0002-opening-stock',
      '0003-online-sold',
      '0004-stock-request',
      '0005-stocktake',
      '0006-stocktake-cost',
      '0007-stocktake-item-variant',
    ]);
    expect(await migrate(db, migrations(schema), schema)).toEqual([]);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pool.end();
  });

  const outbox = async () =>
    (
      await pool.query<{ payload: Envelope }>(`SELECT "payload" FROM "outbox_event" ORDER BY "seq"`)
    ).rows.map((r) => r.payload);

  it('books receipt, transfer and an online sale event exactly once', async () => {
    await service.setVariant('12', 'B-100', { minStock: 5 });
    await service.book(
      [
        {
          variantId: '12',
          sku: 'B-100',
          location: 'storeroom',
          type: 'receipt',
          quantity: 6,
          unitCost: 1000,
        },
      ],
      'user-1',
    );
    await service.book(
      [
        {
          variantId: '12',
          sku: 'B-100',
          location: 'storeroom',
          type: 'transfer-out',
          quantity: -2,
        },
        {
          variantId: '12',
          sku: 'B-100',
          location: 'shop',
          type: 'transfer-in',
          quantity: 2,
        },
      ],
      'user-1',
    );
    const order = createEvent('commerce.order.placed', 'commerce', {
      orderCode: 'Z7-9',
      channel: 'web',
      lines: [{ sku: 'B-100', variantId: '12', quantity: 3, unitPriceRappen: 2490 }],
      totalRappen: 7470,
    });
    for (let i = 0; i < 2; i++) {
      await handleOnce(
        db,
        'inventory',
        order,
        (tx, e) => service.bookIn(tx, movementsFor(e, 'storeroom'), null).then(() => undefined),
        schema,
      );
    }

    expect(await service.stock('12')).toMatchObject({
      onHand: { shop: 2, storeroom: 1 },
      total: 3,
      averageCost: 1000,
      minStock: 5,
    });
    expect((await service.reorderList()).map((v) => v.variantId)).toEqual(['12']);

    const events = await outbox();
    expect(events.map((e) => e.type)).toEqual([
      'inventory.stock.changed',
      'inventory.stock.changed',
      'inventory.stock.changed',
      'inventory.reorder.required',
    ]);
    // One revision per booking and variant, so the commerce mirror can drop stale snapshots.
    expect(
      events
        .filter((e) => e.type === 'inventory.stock.changed')
        .map((e) => (e as Envelope<'inventory.stock.changed'>).data.revision),
    ).toEqual([1, 2, 3]);
    // The running online total: only the order's sale counts, once despite the redelivery.
    expect(
      events
        .filter((e) => e.type === 'inventory.stock.changed')
        .map((e) => (e as Envelope<'inventory.stock.changed'>).data.onlineSold),
    ).toEqual([0, 0, 3]);
    expect(events[2]!.data).toMatchObject({
      reason: 'sale',
      onHand: [
        { location: 'shop', quantity: 2 },
        { location: 'storeroom', quantity: 1 },
      ],
    });
  });

  it('keeps the journal append-only and lists negative stock', async () => {
    await expect(pool.query(`UPDATE "stock_movement" SET "quantity" = 1`)).rejects.toThrow(
      /append-only/,
    );
    await expect(pool.query(`DELETE FROM "stock_movement"`)).rejects.toThrow(/append-only/);
    await service.book(
      [
        {
          variantId: '13',
          sku: 'B-101',
          location: 'shop',
          type: 'sale',
          quantity: -1,
        },
      ],
      null,
    );
    expect((await service.clarificationList()).map((v) => v.variantId)).toEqual(['13']);
  });

  it('imports opening stock once and never over existing bookings', async () => {
    const items = [
      {
        variantId: '21',
        sku: 'O-1',
        shop: 2,
        storeroom: 5,
        unitCost: 1200,
        minStock: 3,
      },
      {
        variantId: '20',
        sku: 'O-0',
        shop: 0,
        storeroom: 0,
        unitCost: 800,
        supplier: 'Wheat',
      },
      { variantId: '12', sku: 'B-100', shop: 9, storeroom: 9 },
    ];
    expect(await service.importOpening(items, 'opening:test', 'user-1')).toEqual({
      imported: ['20', '21'],
      skipped: ['12'],
    });
    expect(await service.stock('21')).toMatchObject({
      onHand: { shop: 2, storeroom: 5 },
      averageCost: 1200,
      lastCost: 1200,
      minStock: 3,
    });
    // No stock, but the purchase data is kept for the first receipt.
    expect(await service.stock('20')).toMatchObject({
      total: 0,
      averageCost: 800,
      supplier: 'Wheat',
    });
    expect((await service.stock('12'))?.total).toBe(3);
    // Repeating the import changes nothing.
    expect(
      await service.importOpening(
        [
          { ...items[0]!, shop: 50 },
          { ...items[1]!, shop: 4, supplier: 'Other' },
        ],
        'opening:test',
        null,
      ),
    ).toEqual({ imported: [], skipped: ['20', '21'] });
    expect((await service.stock('20'))?.supplier).toBe('Wheat');
    // A zero opening stock publishes a zero snapshot for the shop mirror.
    const zero = (await outbox()).filter(
      (e) =>
        e.type === 'inventory.stock.changed' &&
        (e.data as { variantId: string }).variantId === '20',
    );
    expect(zero.map((e) => (e.data as { onHand: unknown }).onHand)).toEqual([
      [
        { location: 'shop', quantity: 0 },
        { location: 'storeroom', quantity: 0 },
      ],
    ]);
    expect((await service.stock('21'))?.onHand.shop).toBe(2);
  });

  it('books a retried request with the same id only once', async () => {
    const id = '6f1c2a40-0000-4000-8000-0000000000aa';
    const receipt = [
      {
        variantId: '15',
        sku: 'B-103',
        location: 'shop' as const,
        type: 'receipt' as const,
        quantity: 4,
      },
    ];
    const first = await service.book(receipt, 'user-1', undefined, id);
    const again = await Promise.all([
      service.book(receipt, 'user-1', undefined, id),
      service.book(receipt, 'user-1', undefined, id),
    ]);
    expect(again).toEqual([first, first]);
    expect((await service.stock('15'))?.total).toBe(4);
    await expect(
      service.book([{ ...receipt[0]!, quantity: 5 }], 'user-1', undefined, id),
    ).rejects.toThrow('request id already used');
  });

  it('serialises concurrent bookings of the same variant', async () => {
    await Promise.all(
      Array.from({ length: 20 }, () =>
        service.book(
          [
            {
              variantId: '14',
              sku: 'B-102',
              location: 'shop',
              type: 'receipt',
              quantity: 1,
            },
          ],
          null,
        ),
      ),
    );
    expect((await service.stock('14'))?.onHand.shop).toBe(20);
  });

  it('counts a partial stocktake and books the differences net of sales meanwhile', async () => {
    const receipt = (variantId: string, quantity: number, unitCost?: number) =>
      service.book(
        [
          {
            variantId,
            sku: `S-${variantId}`,
            location: 'shop',
            type: 'receipt',
            quantity,
            unitCost,
            reference: 'LS-30',
          },
        ],
        null,
      );
    await receipt('30', 10, 500);
    await receipt('31', 4);
    await receipt('30', 2, 500);
    // Labels "all from this goods receipt": quantities per variant in receipt order.
    expect(await service.receiptLines('LS-30')).toEqual([
      { variantId: '30', sku: 'S-30', quantity: 12 },
      { variantId: '31', sku: 'S-31', quantity: 4 },
    ]);
    expect(await service.receiptLines('unknown')).toEqual([]);
    await service.book(
      [
        {
          variantId: '30',
          sku: 'S-30',
          location: 'shop',
          type: 'correction',
          quantity: -2,
          reason: 'miscount',
        },
      ],
      null,
    );
    const opened = await stocktakes.open(
      'partial',
      'stocktake:shop',
      {
        location: 'shop',
        variants: [
          { variantId: '30', sku: 'S-30' },
          { variantId: '31', sku: 'S-31' },
        ],
      },
      'manager',
    );
    expect(opened.lines.map((l) => [l.variantId, l.location, l.counted])).toEqual([
      ['30', 'shop', null],
      ['31', 'shop', null],
    ]);
    // Two people scan the same variant; one overwrites another variant.
    await stocktakes.count(
      opened.id,
      [{ variantId: '30', sku: 'S-30', location: 'shop', add: 1 }],
      'a',
    );
    await stocktakes.count(
      opened.id,
      [{ variantId: '30', sku: 'S-30', location: 'shop', add: 6 }],
      'b',
    );
    // A sale after the count is netted on closing: 7 counted of 10 → -3, minus the sale.
    await service.book(
      [
        {
          variantId: '30',
          sku: 'S-30',
          location: 'shop',
          type: 'correction',
          quantity: -1,
          reason: 'damage',
        },
      ],
      null,
    );
    expect((await stocktakes.list())[0]).toMatchObject({
      id: opened.id,
      status: 'open',
      closedAt: null,
    });
    const counted = await stocktakes.get(opened.id);
    expect(counted.lines[0]).toMatchObject({
      expected: 10,
      counted: 7,
      difference: -3,
    });

    await stocktakes.close(opened.id, 'zero', 'manager');
    expect((await service.stock('30'))?.onHand.shop).toBe(6);
    // Not counted, set to 0.
    expect((await service.stock('31'))?.onHand.shop).toBe(0);
    // The list keeps the average purchase price of the closing when a later receipt moves it.
    await receipt('30', 6, 1100);
    const closed = await stocktakes.get(opened.id);
    expect(closed.status).toBe('closed');
    expect(closed.closedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(closed.lines[0]).toMatchObject({ averageCost: 500, value: -1500 });
    // The uncounted variant shows as counted 0 against the stock it had (the booked loss).
    expect(closed.lines[1]).toMatchObject({ averageCost: null, counted: 0 });
    expect(closed.lines[1]!.expected).toBeGreaterThan(0);
    expect(closed.lines[1]!.difference).toBe(-closed.lines[1]!.expected!);
    await expect(stocktakes.close(opened.id, 'zero', 'manager')).rejects.toThrow('not open');
  });

  it('blocks staff bookings while a full stocktake is open', async () => {
    const full = await stocktakes.open('full', 'stocktake:year-end', {}, 'manager');
    await expect(
      service.book(
        [
          {
            variantId: '30',
            sku: 'S-30',
            location: 'shop',
            type: 'receipt',
            quantity: 1,
          },
        ],
        null,
      ),
    ).rejects.toThrow('full stocktake is open');
    await expect(stocktakes.open('full', 'again', {}, 'manager')).rejects.toThrow('already open');
    await stocktakes.cancel(full.id, 'manager');
    await service.book(
      [
        {
          variantId: '30',
          sku: 'S-30',
          location: 'shop',
          type: 'receipt',
          quantity: 1,
        },
      ],
      null,
    );
  });
  it('keeps one open count per variant and location', async () => {
    const scope = { location: 'shop' as const, variants: [{ variantId: '30', sku: 'S-30' }] };
    const first = await stocktakes.open('partial', 'stocktake:a', scope, 'manager');
    // The same article again: its difference would be booked twice.
    await expect(stocktakes.open('partial', 'stocktake:b', scope, 'manager')).rejects.toThrow(
      'another open stocktake',
    );
    const other = await stocktakes.open(
      'partial',
      'stocktake:c',
      { location: 'shop', variants: [{ variantId: '31', sku: 'S-31' }] },
      'manager',
    );
    await expect(
      stocktakes.count(
        other.id,
        [{ variantId: '30', sku: 'S-30', location: 'shop', add: 1 }],
        null,
      ),
    ).rejects.toThrow('another open stocktake');
    // A full stocktake waits until the partial ones are closed.
    await expect(stocktakes.open('full', 'stocktake:year', {}, 'manager')).rejects.toThrow(
      'close the open stocktakes',
    );
    await stocktakes.cancel(first.id, 'manager');
    await stocktakes.cancel(other.id, 'manager');
  });
});
