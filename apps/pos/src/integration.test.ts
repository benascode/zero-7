/** Pos service against a real PostgreSQL; runs when ZERO7_IT_DATABASE_URL is set (CI). */
import { randomUUID } from 'node:crypto';
import type { Envelope } from '@zero7/contracts';
import { migrate, pgDb } from '@zero7/service-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Catalog } from './catalog.js';
import type { Env } from './env.js';
import { migrations } from './migrations.js';
import { PosService } from './pos.service.js';

const url = process.env.ZERO7_IT_DATABASE_URL;
const schema = `pos_it_${process.pid}`;

/** Prices as the commerce core would return them. */
const catalog: Catalog = {
  variants: (ids) =>
    Promise.resolve(
      new Map(
        [
          { variantId: '12', sku: 'B-100', name: 'Body', unitPriceRappen: 2497, vatRateBp: 810 },
          { variantId: '30', sku: 'BK-1', name: 'Buch', unitPriceRappen: 1990, vatRateBp: 260 },
        ]
          .filter((v) => ids.includes(v.variantId))
          .map((v) => [v.variantId, v]),
      ),
    ),
};

describe.skipIf(!url)('pos service (PostgreSQL)', () => {
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const db = pgDb(pool);
  const pos = new PosService(
    db,
    {
      DB_SCHEMA: schema,
      POS_DISCOUNT_LIMIT_PERCENT: 10,
      STORE_LEGAL_NAME: 'zero-7 GmbH',
      STORE_UID: 'CHE-123.456.789 MWST',
    } as Env,
    catalog,
  );
  const creds = { cookie: 'session=x' };
  let central = '';
  let mobile = '';

  beforeAll(async () => {
    expect(await migrate(db, migrations(schema), schema)).toEqual([
      '0001-pos',
      '0002-device-binding',
      '0003-refunds-discounts',
      '0004-receipt-copies',
    ]);
    central = (
      await pos.createRegister({ name: 'Zentrale Kasse', cashDrawer: true, location: 'shop' })
    ).id;
    mobile = (await pos.createRegister({ name: 'iPhone 1', cashDrawer: false, location: 'shop' }))
      .id;
    await expect(
      pos.createRegister({ name: 'Zweite Kasse', cashDrawer: true, location: 'shop' }),
    ).rejects.toThrow('already a central register');
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pool.end();
  });

  it('sells at the central register with cash rounding, once per receipt id', async () => {
    const { id: sessionId } = await pos.openSession(central, 20000, 'user-1', central);
    await expect(pos.openSession(central, 0, 'user-1', central)).rejects.toThrow('open session');

    const id = randomUUID();
    const input = {
      id,
      sessionId,
      payment: 'cash' as const,
      expectedTotalRappen: 6984,
      lines: [
        { variantId: '12', quantity: 1 },
        { variantId: '30', quantity: 1 },
        { variantId: '12', quantity: 1 },
      ],
    };
    const receipt = await pos.createReceipt(input, 'user-1', creds, central);
    expect(receipt).toMatchObject({
      totalRappen: 6984,
      payableRappen: 6985,
      roundingRappen: 1,
      lines: [
        { variantId: '12', quantity: 2, unitPriceRappen: 2497 },
        { variantId: '30', quantity: 1 },
      ],
    });
    expect(receipt.number).toMatch(/^\d{4}-000001$/);
    // A retry (e.g. after a timeout) returns the same receipt; nothing is sold twice.
    expect(await pos.createReceipt(input, 'user-1', creds, central)).toEqual(receipt);
    // Reusing the id for a different sale is refused instead of silently returning the first.
    await expect(
      pos.createReceipt(
        { ...input, lines: [{ variantId: '12', quantity: 2 }] },
        'user-1',
        creds,
        central,
      ),
    ).rejects.toThrow('receipt id already used');
    await expect(
      pos.createReceipt({ ...input, payment: 'card' }, 'user-1', creds, central),
    ).rejects.toThrow('receipt id already used');
    await expect(
      pos.createReceipt({ ...input, expectedTotalRappen: 599 }, 'user-1', creds, central),
    ).rejects.toThrow('receipt id already used');
    // A price change between scanning and paying fails the sale.
    await expect(
      pos.createReceipt(
        { ...input, id: randomUUID(), expectedTotalRappen: 6900 },
        'user-1',
        creds,
        central,
      ),
    ).rejects.toThrow('prices have changed');
    const second = await pos.createReceipt(
      {
        ...input,
        id: randomUUID(),
        payment: 'card',
        expectedTotalRappen: 1990,
        lines: [{ variantId: '30', quantity: 1 }],
      },
      'user-1',
      creds,
      central,
    );
    expect(second.number).toMatch(/-000002$/);

    const events = (
      await pool.query<{ payload: Envelope<'pos.receipt.completed'> }>(
        `SELECT "payload" FROM "outbox_event" ORDER BY "seq"`,
      )
    ).rows.map((r) => r.payload);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'pos.receipt.completed',
      source: 'pos',
      data: { receiptNumber: receipt.number, location: 'shop', totalRappen: 6985, payment: 'cash' },
    });

    expect(await pos.currentSession(central)).toMatchObject({ id: sessionId });
    const report = await pos.closeSession(sessionId, 27000, 'user-2', central);
    expect(await pos.currentSession(central)).toBeNull();
    expect(report).toMatchObject({
      receipts: 2,
      byPayment: { cash: 6985, card: 1990, twint: 0 },
      openingFloatRappen: 20000,
      expectedCashRappen: 26985,
      countedCashRappen: 27000,
      differenceRappen: 15,
    });
    expect(report.vat).toEqual([
      { rateBp: 810, grossRappen: 4994, vatRappen: 374 },
      { rateBp: 260, grossRappen: 3980, vatRappen: 100 },
    ]);
    await expect(
      pos.createReceipt({ ...input, id: randomUUID() }, 'user-1', creds, central),
    ).rejects.toThrow('session is closed');
  });

  it('refuses cash at a mobile register and unknown variants', async () => {
    const { id: sessionId } = await pos.openSession(mobile, 0, 'user-1', mobile);
    const base = {
      sessionId,
      expectedTotalRappen: 2497,
      lines: [{ variantId: '12', quantity: 1 }],
    };
    await expect(
      pos.createReceipt({ ...base, id: randomUUID(), payment: 'cash' }, 'user-1', creds, mobile),
    ).rejects.toThrow('central register');
    await expect(
      pos.createReceipt(
        { ...base, id: randomUUID(), payment: 'twint', lines: [{ variantId: '99', quantity: 1 }] },
        'user-1',
        creds,
        mobile,
      ),
    ).rejects.toThrow('unknown variant');
    await expect(
      pos.createReceipt(
        {
          ...base,
          id: randomUUID(),
          payment: 'card',
          lines: [{ variantId: '12', quantity: 1001 }],
        },
        'user-1',
        creds,
        mobile,
      ),
    ).rejects.toThrow('quantity too high');
    await expect(pos.openSession(mobile, 100, 'user-1', mobile)).rejects.toThrow();
  });

  it('keeps receipts and the journal append-only, with an intact hash chain', async () => {
    await expect(pool.query(`UPDATE "receipt" SET "total" = 0`)).rejects.toThrow('append-only');
    await expect(pool.query(`DELETE FROM "journal_entry"`)).rejects.toThrow('append-only');
    await expect(pool.query(`TRUNCATE "journal_entry"`)).rejects.toThrow('append-only');
    expect(await pos.verifyJournal()).toEqual({ entries: 5, brokenAt: null });
  });

  it('serialises concurrent receipts into a gap-free sequence', async () => {
    const { id: sessionId } = await pos.openSession(central, 0, 'user-1', central);
    const numbers = await Promise.all(
      Array.from({ length: 20 }, () =>
        pos
          .createReceipt(
            {
              id: randomUUID(),
              sessionId,
              payment: 'card',
              expectedTotalRappen: 1990,
              lines: [{ variantId: '30', quantity: 1 }],
            },
            'user-1',
            creds,
            central,
          )
          .then((r) => Number(r.number.slice(5))),
      ),
    );
    expect(numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 3));
    expect((await pos.verifyJournal()).brokenAt).toBeNull();
  });

  it('pairs a device once per code and refuses registers of other devices', async () => {
    const { code } = await pos.createPairing(mobile, 'manager');
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{10}$/);
    const { register, token } = await pos.pairDevice(code.toLowerCase(), 'user-1');
    expect(register).toMatchObject({ id: mobile, paired: true });
    expect((await pos.deviceRegister(token))?.id).toBe(mobile);
    expect(await pos.deviceRegister('other-token')).toBeNull();
    // Single use.
    await expect(pos.pairDevice(code, 'user-1')).rejects.toThrow('invalid or expired');
    // A device paired with the mobile register cannot open or use the central one.
    await expect(pos.openSession(central, 0, 'user-1', mobile)).rejects.toThrow('not paired');
    // The central register still has the open session of the previous test.
    const centralSession = (await pos.currentSession(central))!.id;
    await expect(
      pos.createReceipt(
        {
          id: randomUUID(),
          sessionId: centralSession,
          payment: 'cash',
          expectedTotalRappen: 1990,
          lines: [{ variantId: '30', quantity: 1 }],
        },
        'user-1',
        creds,
        mobile,
      ),
    ).rejects.toThrow('not paired');
    await expect(pos.closeSession(centralSession, 0, 'user-1', mobile)).rejects.toThrow(
      'not paired',
    );
    // Pairing again replaces the old device.
    const second = await pos.pairDevice(
      (await pos.createPairing(mobile, 'manager')).code,
      'user-2',
    );
    expect(await pos.deviceRegister(token)).toBeNull();
    expect((await pos.deviceRegister(second.token))?.id).toBe(mobile);
    expect((await pos.verifyJournal()).brokenAt).toBeNull();
  });

  it('gives discounts with a reason, within the limit unless store management', async () => {
    const sessionId =
      (await pos.currentSession(central))?.id ??
      (await pos.openSession(central, 0, 'user-1', central)).id;
    const sale = {
      sessionId,
      payment: 'card' as const,
      lines: [
        { variantId: '12', quantity: 2, discount: { kind: 'percent' as const, basisPoints: 1000 } },
        { variantId: '30', quantity: 1 },
      ],
    };
    // 2 × 24.97 − 10 % (4.99) + 19.90
    const expectedTotalRappen = 4994 - 499 + 1990;
    await expect(
      pos.createReceipt({ ...sale, id: randomUUID(), expectedTotalRappen }, 'u', creds, central),
    ).rejects.toThrow('needs a reason');
    const receipt = await pos.createReceipt(
      { ...sale, id: randomUUID(), expectedTotalRappen, reason: 'Treuerabatt' },
      'u',
      creds,
      central,
    );
    expect(receipt).toMatchObject({
      kind: 'sale',
      totalRappen: expectedTotalRappen,
      discountRappen: 499,
      reason: 'Treuerabatt',
    });
    expect(receipt.vat[0]).toMatchObject({ rateBp: 810, grossRappen: 4495 });

    const big = {
      ...sale,
      lines: [{ variantId: '30', quantity: 1 }],
      discount: { kind: 'percent' as const, basisPoints: 2000 },
      expectedTotalRappen: 1592,
      reason: 'Mangel',
    };
    await expect(
      pos.createReceipt({ ...big, id: randomUUID() }, 'u', creds, central),
    ).rejects.toThrow('above the limit');
    expect(
      (await pos.createReceipt({ ...big, id: randomUUID() }, 'm', creds, central, true))
        .totalRappen,
    ).toBe(1592);
  });

  it('cancels and returns sales as counter-receipts with stock events', async () => {
    const sessionId =
      (await pos.currentSession(central))?.id ??
      (await pos.openSession(central, 0, 'user-1', central)).id;
    const card = await pos.createReceipt(
      {
        id: randomUUID(),
        sessionId,
        payment: 'card',
        expectedTotalRappen: 1990,
        lines: [{ variantId: '30', quantity: 1 }],
      },
      'u',
      creds,
      central,
    );
    const storno = {
      id: randomUUID(),
      kind: 'storno' as const,
      sessionId,
      originalNumber: card.number,
      reason: 'Falsch erfasst',
      expectedTotalRappen: 1990,
    };
    const cancelled = await pos.refund(storno, 'u', central);
    expect(cancelled).toMatchObject({
      kind: 'storno',
      refersTo: card.id,
      payment: 'card',
      totalRappen: -1990,
      payableRappen: -1990,
    });
    expect(await pos.refund(storno, 'u', central)).toEqual(cancelled);
    // The same id for a different refund is no retry.
    await expect(pos.refund({ ...storno, reason: 'Anderer Grund' }, 'u', central)).rejects.toThrow(
      'already used',
    );
    await expect(pos.refund({ ...storno, id: randomUUID() }, 'u', central)).rejects.toThrow(
      'already cancelled',
    );

    const cash = await pos.createReceipt(
      {
        id: randomUUID(),
        sessionId,
        payment: 'cash',
        expectedTotalRappen: 7491,
        lines: [{ variantId: '12', quantity: 3 }],
      },
      'u',
      creds,
      central,
    );
    const ret = {
      kind: 'return' as const,
      sessionId,
      originalNumber: cash.number,
      reason: 'Zu klein',
    };
    const first = await pos.refund(
      {
        ...ret,
        id: randomUUID(),
        lines: [{ variantId: '12', quantity: 1 }],
        expectedTotalRappen: 2497,
      },
      'u',
      central,
    );
    expect(first).toMatchObject({ kind: 'return', totalRappen: -2497, payableRappen: -2495 });
    // The till still shows the payout from before that return (2495; now 4995 - 2495 = 2500).
    await expect(
      pos.refund(
        {
          ...ret,
          id: randomUUID(),
          lines: [{ variantId: '12', quantity: 1 }],
          expectedTotalRappen: 2497,
          expectedPayableRappen: 2495,
        },
        'u',
        central,
      ),
    ).rejects.toThrow('refund amount has changed');
    await expect(
      pos.refund(
        { ...storno, id: randomUUID(), originalNumber: cash.number, expectedTotalRappen: 7491 },
        'u',
        central,
      ),
    ).rejects.toThrow('has returns');
    await expect(
      pos.refund(
        {
          ...ret,
          id: randomUUID(),
          lines: [{ variantId: '12', quantity: 3 }],
          expectedTotalRappen: 7491,
        },
        'u',
        central,
      ),
    ).rejects.toThrow('more than is left');
    // A mobile register gives no cash back.
    const mobileSession =
      (await pos.currentSession(mobile))?.id ?? (await pos.openSession(mobile, 0, 'u', mobile)).id;
    await expect(
      pos.refund(
        {
          ...ret,
          id: randomUUID(),
          sessionId: mobileSession,
          lines: [{ variantId: '12', quantity: 1 }],
          expectedTotalRappen: 2497,
        },
        'u',
        mobile,
      ),
    ).rejects.toThrow('cash refunds only at the central register');
    // The rest takes exactly what is left of the line.
    const rest = await pos.refund(
      {
        ...ret,
        id: randomUUID(),
        lines: [{ variantId: '12', quantity: 2 }],
        expectedTotalRappen: 4994,
      },
      'u',
      central,
    );
    expect(rest.payableRappen).toBe(-4995);
    expect(await pos.refundable(cash.number)).toMatchObject({
      stornoed: false,
      lines: [{ variantId: '12', left: 0, refundedRappen: 7491 }],
      refunded: { totalRappen: 7491, payableRappen: 7490 },
    });

    const refunded = (
      await pool.query<{ payload: Envelope<'pos.receipt.refunded'> }>(
        `SELECT "payload" FROM "outbox_event" WHERE "payload"->>'type' = 'pos.receipt.refunded' ORDER BY "seq"`,
      )
    ).rows.map((r) => r.payload.data);
    expect(refunded.map((d) => [d.kind, d.originalReceiptNumber, d.totalRappen])).toEqual([
      ['storno', card.number, 1990],
      ['return', cash.number, 2495],
      ['return', cash.number, 4995],
    ]);

    const listed = await pos.sessionReceipts(sessionId, central);
    expect(listed.find((r) => r.id === card.id)).toMatchObject({ stornoed: true });
    expect(listed.find((r) => r.id === cash.id)).toMatchObject({ returned: true, stornoed: false });

    const report = await pos.closeSession(sessionId, 0, 'u', central);
    expect(report.refunds).toBe(3);
    expect(report.byPayment.cash).toBe(7490 - 2495 - 4995);
    expect((await pos.verifyJournal()).brokenAt).toBeNull();
  });

  it('prints and mails receipts of its own register only, once per request, a few per receipt', async () => {
    const sessionId =
      (await pos.currentSession(central))?.id ??
      (await pos.openSession(central, 0, 'u', central)).id;
    const sold = await pos.createReceipt(
      {
        id: randomUUID(),
        sessionId,
        payment: 'card',
        expectedTotalRappen: 1990,
        lines: [{ variantId: '30', quantity: 1 }],
      },
      'u',
      creds,
      central,
    );
    const own = { registerId: central, anyRegister: false };
    const doc = await pos.receiptDocument(sold.number, own);
    expect(doc?.document).toMatchObject({
      store: { name: 'zero-7 GmbH', uid: 'CHE-123.456.789 MWST' },
      register: 'Zentrale Kasse',
      vat: [{ code: 'A', rateBp: 260 }],
    });
    // Another register's device sees nothing; store management sees every register.
    expect(
      await pos.receiptDocument(sold.number, { registerId: mobile, anyRegister: false }),
    ).toBeNull();
    expect(
      await pos.receiptDocument(sold.number, { registerId: mobile, anyRegister: true }),
    ).not.toBeNull();

    const mail = {
      id: randomUUID(),
      number: sold.number,
      to: 'kunde@example.com',
      locale: 'de' as const,
    };
    await pos.emailReceipt(mail, 'u', own);
    await pos.emailReceipt(mail, 'u', own); // retry: no second mail
    const other = await pos.createReceipt(
      {
        id: randomUUID(),
        sessionId,
        payment: 'card',
        expectedTotalRappen: 1990,
        lines: [{ variantId: '30', quantity: 1 }],
      },
      'u',
      creds,
      central,
    );
    await expect(pos.emailReceipt({ ...mail, number: other.number }, 'u', own)).rejects.toThrow(
      'already used',
    );
    await pos.emailReceipt({ ...mail, id: randomUUID() }, 'u', own);
    await pos.emailReceipt({ ...mail, id: randomUUID() }, 'u', own);
    await expect(pos.emailReceipt({ ...mail, id: randomUUID() }, 'u', own)).rejects.toThrow(
      'too many e-mails',
    );
    await expect(
      pos.emailReceipt({ ...mail, id: randomUUID() }, 'u', {
        registerId: mobile,
        anyRegister: false,
      }),
    ).rejects.toThrow('receipt not found');
    const mailed = await pool.query<{ payload: Envelope<'pos.receipt.emailed'> }>(
      `SELECT "payload" FROM "outbox_event" WHERE "payload"->>'type' = 'pos.receipt.emailed'`,
    );
    expect(mailed.rows).toHaveLength(3);
    expect(mailed.rows[0]?.payload.data.receipt.number).toBe(sold.number);
  });
});
