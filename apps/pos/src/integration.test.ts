/** Pos service against a real PostgreSQL; runs when ZERO7_IT_DATABASE_URL is set (CI). */
import { randomUUID } from 'node:crypto';
import type { Envelope } from '@zero7/contracts';
import { migrate, pgDb } from '@zero7/service-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Catalog } from './catalog.js';
import type { Env } from './env.js';
import { migrations } from './migrations.js';
import { Bexio } from './bexio.js';
import { swissDate } from './bookkeeping.js';
import { BookkeepingService } from './bookkeeping.service.js';
import { PosService } from './pos.service.js';
import { CardPayments, type StripeApi } from './card-payments.js';
import type Stripe from 'stripe';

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

/** In-memory Stripe: intents, refunds and readers, enough for the till's flows. */
function fakeStripe() {
  const intents = new Map<string, Stripe.PaymentIntent>();
  const refunds: Stripe.Refund[] = [];
  const keys = new Map<string, unknown>();
  let readerIntent: string | null = null;
  const once = <T>(key: string | undefined, make: () => T): T => {
    if (key && keys.has(key)) return keys.get(key) as T;
    const value = make();
    if (key) keys.set(key, value);
    return value;
  };
  const api = {
    paymentIntents: {
      create: (p: Stripe.PaymentIntentCreateParams, o?: Stripe.RequestOptions) => {
        // Removed in the API version of the SDK (2026-12-16): Stripe answers 400.
        if ('payment_method_types' in p) return Promise.reject(new Error('400'));
        return Promise.resolve(
          once(o?.idempotencyKey, () => {
            const intent = {
              id: `pi_${intents.size + 1}`,
              amount: p.amount,
              amount_received: 0,
              currency: p.currency,
              metadata: p.metadata,
              status: p.confirm ? 'requires_action' : 'requires_payment_method',
              next_action: p.confirm
                ? { type: 'redirect_to_url', redirect_to_url: { url: 'https://pay.example/twint' } }
                : null,
              last_payment_error: null,
              latest_charge: null,
            } as unknown as Stripe.PaymentIntent;
            intents.set(intent.id, intent);
            return intent;
          }),
        );
      },
      retrieve: (id: string) => Promise.resolve({ ...intents.get(id)! }),
      cancel: (id: string) => {
        const i = intents.get(id)!;
        if (i.status === 'succeeded') return Promise.reject(new Error('already paid'));
        i.status = 'canceled';
        return Promise.resolve(i);
      },
    },
    refunds: {
      list: (p: { payment_intent: string }) =>
        Promise.resolve({
          data: refunds.filter((r) => r.payment_intent === p.payment_intent),
          has_more: false,
        }),
      retrieve: (id: string) => Promise.resolve(refunds.find((r) => r.id === id)!),
      create: (p: Stripe.RefundCreateParams, o?: Stripe.RequestOptions) =>
        Promise.resolve(
          once(o?.idempotencyKey, () => {
            const refund = {
              id: `re_${refunds.length + 1}`,
              status: 'succeeded',
              amount: p.amount,
              payment_intent: p.payment_intent,
              metadata: p.metadata,
            } as unknown as Stripe.Refund;
            refunds.push(refund);
            return refund;
          }),
        ),
    },
    terminal: {
      readers: {
        create: () => Promise.resolve({ id: 'tmr_1' }),
        retrieve: () =>
          Promise.resolve({
            id: 'tmr_1',
            action: readerIntent
              ? {
                  type: 'process_payment_intent',
                  status: 'in_progress',
                  process_payment_intent: { payment_intent: readerIntent },
                }
              : null,
          }),
        processPaymentIntent: (_id: string, p: { payment_intent: string }) => {
          readerIntent = p.payment_intent;
          return Promise.resolve({});
        },
        cancelAction: () => {
          readerIntent = null;
          return Promise.resolve({});
        },
      },
      locations: { create: () => Promise.resolve({ id: 'tml_1' }) },
    },
    testHelpers: {
      terminal: {
        readers: {
          presentPaymentMethod: () => {
            const i = readerIntent ? intents.get(readerIntent) : undefined;
            if (i) {
              i.status = 'succeeded';
              i.amount_received = i.amount;
              i.latest_charge = {
                refunded: false,
                amount_refunded: 0,
                payment_method_details: {
                  card_present: {
                    brand: 'visa',
                    last4: '4242',
                    receipt: {
                      application_preferred_name: 'Visa Credit',
                      dedicated_file_name: 'A0000000031010',
                      account_type: 'credit',
                    },
                  },
                },
              } as unknown as Stripe.Charge;
            }
            readerIntent = null;
            return Promise.resolve({});
          },
        },
      },
    },
  };
  return { api: api as unknown as StripeApi, intents, refunds };
}

/** bexio API as far as the closing needs it (accounts, sales taxes, manual entries). */
function fakeBexio() {
  const accounts = new Map([
    ['1000', 10],
    ['1090', 19],
    ['3200', 32],
    ['3800', 38],
    ['2000', 20],
  ]);
  const failing = { lookup: false };
  const posted: unknown[] = [];
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (url.pathname === '/2.0/accounts') {
      return json(
        offset > 0
          ? []
          : [...accounts].map(([no, id]) => ({ id, account_no: no, is_active: true })),
      );
    }
    if (url.pathname === '/3.0/taxes') {
      return json(
        offset > 0
          ? []
          : [
              { id: 81, value: 8.1, is_active: true },
              { id: 26, value: 2.6, is_active: true },
            ],
      );
    }
    if (url.pathname === '/3.0/accounting/manual_entries' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { reference_nr: string };
      posted.push(body);
      return json({ id: posted.length, ...body }, 201);
    }
    if (url.pathname === '/3.0/accounting/manual_entries') {
      if (failing.lookup) return json({ error_code: 401, message: 'Unauthorized' }, 401);
      return json(
        offset > 0
          ? []
          : posted.map((p, i) => ({
              id: i + 1,
              reference_nr: (p as { reference_nr: string }).reference_nr,
            })),
      );
    }
    return json({ error_code: 404, message: 'Page not found' }, 404);
  }) as typeof fetch;
  return {
    client: new Bexio('test-token-0123456789', 'https://bexio.example', fetchImpl),
    accounts,
    posted,
    failing,
  };
}

const ACCOUNTS = {
  BOOKKEEPING_ACCOUNT_CASH: '1000',
  BOOKKEEPING_ACCOUNT_CARD: '1090',
  BOOKKEEPING_ACCOUNT_TWINT: '1090',
  BOOKKEEPING_ACCOUNT_REVENUE: '3200',
  BOOKKEEPING_ACCOUNT_ROUNDING: '3800',
  BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE: '3800',
  BOOKKEEPING_ACCOUNT_REFUNDS_DUE: '2000',
};

describe.skipIf(!url)('pos service (PostgreSQL)', () => {
  const bexio = fakeBexio();
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const db = pgDb(pool);
  const env = {
    DB_SCHEMA: schema,
    POS_DISCOUNT_LIMIT_PERCENT: 10,
    STORE_LEGAL_NAME: 'zero-7 GmbH',
    STORE_UID: 'CHE-123.456.789 MWST',
  } as Env;
  // Card and TWINT booked as paid on an external terminal (no Stripe configured).
  const pos = new PosService(db, env, catalog, new CardPayments(undefined));
  const stripe = fakeStripe();
  const stripePos = new PosService(db, env, catalog, new CardPayments(undefined, stripe.api));
  const twintPos = new PosService(
    db,
    { ...env, POS_PUBLIC_URL: 'https://kasse.example.ch' },
    catalog,
    new CardPayments(undefined, stripe.api),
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
      '0005-card-payments',
      '0006-bexio-export',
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

    // Books: the closing as one compound entry, as CSV and to bexio once.
    const books = new BookkeepingService(db, { ...env, ...ACCOUNTS }, bexio.client);
    const day = swissDate(new Date(report.closedAt));
    expect(await books.day(day)).toContainEqual(
      expect.objectContaining({
        kind: 'session',
        id: sessionId,
        label: 'Zentrale Kasse',
        amountRappen: 8975,
      }),
    );
    const csv = await books.dayCsv(day);
    expect(csv).toContain(`${day};zero7 ${sessionId};1000;;70.00;;`);
    expect(csv).toContain(`;;3200;49.94;8.1;`);
    bexio.accounts.delete('3800');
    await books.queue('session', sessionId);
    await books.sweep();
    expect((await books.day(day)).find((d) => d.id === sessionId)?.bexio).toMatchObject({
      status: 'failed',
      error: 'account 3800 not in bexio',
    });
    bexio.accounts.set('3800', 38);
    await books.queue('session', sessionId);
    await books.sweep();
    await books.sweep();
    expect(bexio.posted).toHaveLength(1);
    const posted = bexio.posted[0] as {
      type: string;
      reference_nr: string;
      entries: Record<string, number>[];
    };
    expect(posted).toMatchObject({
      type: 'manual_compound_entry',
      reference_nr: `zero7 ${sessionId}`,
    });
    expect(posted.entries).toContainEqual(
      expect.objectContaining({ debit_account_id: 10, amount: 70 }),
    );
    expect(posted.entries).toContainEqual(
      expect.objectContaining({
        credit_account_id: 32,
        tax_id: 81,
        tax_account_id: 32,
        amount: 49.94,
      }),
    );
    const side = (debit: boolean) =>
      posted.entries
        .filter((e) => 'debit_account_id' in e === debit)
        .reduce((sum, e) => sum + (e.amount ?? 0), 0);
    expect(side(true)).toBeCloseTo(side(false), 2);
    expect((await books.day(day)).find((d) => d.id === sessionId)?.bexio?.status).toBe('booked');
    // A lost answer: the entry is found by its reference, not booked a second time.
    await pool.query(
      `UPDATE "bexio_export" SET "status" = 'sending', "updated_at" = now() - interval '1 hour'`,
    );
    // bexio cannot be asked (token expired): the entry stays "sending", nothing is resent.
    bexio.failing.lookup = true;
    await books.sweep();
    expect((await books.day(day)).find((d) => d.id === sessionId)?.bexio?.status).toBe('sending');
    bexio.failing.lookup = false;
    // Looked at again after the next interval only.
    await books.sweep();
    expect((await books.day(day)).find((d) => d.id === sessionId)?.bexio?.status).toBe('sending');
    await pool.query(`UPDATE "bexio_export" SET "updated_at" = now() - interval '1 hour'`);
    await books.sweep();
    expect(bexio.posted).toHaveLength(1);
    expect((await books.day(day)).find((d) => d.id === sessionId)?.bexio?.status).toBe('booked');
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

  it('books card and TWINT through Stripe from the stored sale once paid, and refunds there', async () => {
    const sessionId =
      (await stripePos.currentSession(mobile))?.id ??
      (await stripePos.openSession(mobile, 0, 'u', mobile)).id;
    const sale = {
      id: randomUUID(),
      sessionId,
      payment: 'card' as const,
      expectedTotalRappen: 1990,
      lines: [{ variantId: '30', quantity: 1 }],
    };
    // No reader yet: no card payment.
    await expect(stripePos.startPayment(sale, 'u', creds, mobile)).rejects.toThrow(
      'no card reader',
    );
    expect((await stripePos.connectReader(mobile, undefined)).cardReader).toBe(true);
    // A card receipt is never booked without its payment.
    await expect(stripePos.createReceipt(sale, 'u', creds, mobile)).rejects.toThrow(
      'run through the payment provider',
    );

    const started = await stripePos.startPayment(sale, 'u', creds, mobile);
    expect(started).toMatchObject({ status: 'pending', amountRappen: 1990, method: 'card' });
    // Sending again (reload, lost answer) returns the same payment, no second intent.
    await stripePos.startPayment(sale, 'u', creds, mobile);
    expect(stripe.intents.size).toBe(1);
    // The same id with another basket is refused.
    await expect(
      stripePos.startPayment(
        { ...sale, expectedTotalRappen: 3980, lines: [{ variantId: '30', quantity: 2 }] },
        'u',
        creds,
        mobile,
      ),
    ).rejects.toThrow('receipt id already used');
    // Running payment: cash with the same id is refused.
    await expect(
      stripePos.createReceipt({ ...sale, payment: 'cash' }, 'u', creds, mobile),
    ).rejects.toThrow('payment is still running');

    // Another device cannot see it.
    await expect(stripePos.paymentState(sale.id, central)).rejects.toThrow('payment not found');

    const paid = await stripePos.simulateCard(sale.id, mobile, 'approve');
    expect(paid.status).toBe('succeeded');
    const number = paid.receipt?.number ?? '';
    const receipt = await stripePos.receiptByNumber(number);
    expect(receipt).toMatchObject({
      id: sale.id,
      payment: 'card',
      paymentRef: 'pi_1',
      card: { brand: 'visa', last4: '4242', aid: 'A0000000031010', accountType: 'credit' },
    });
    // Polling again books nothing twice; the till's own retry gets the same receipt.
    expect((await stripePos.paymentState(sale.id, mobile)).receipt?.number).toBe(number);
    expect((await stripePos.createReceipt(sale, 'u', creds, mobile)).number).toBe(number);

    // Return: the counter-receipt reserves the refund, Stripe pays it back once.
    const refund = {
      id: randomUUID(),
      kind: 'return' as const,
      sessionId,
      originalNumber: number,
      lines: [{ variantId: '30', quantity: 1 }],
      reason: 'Passt nicht',
      expectedTotalRappen: 1990,
    };
    const counter = await stripePos.refund(refund, 'u', mobile);
    expect(counter.refundStatus).toBe('succeeded');
    await stripePos.refund(refund, 'u', mobile);
    expect(stripe.refunds).toHaveLength(1);
    expect(stripe.refunds[0]).toMatchObject({
      payment_intent: 'pi_1',
      amount: 1990,
      metadata: { zero7ReceiptId: refund.id },
    });

    // Fully discounted: booked at once, nothing at Stripe.
    const gift = {
      ...sale,
      id: randomUUID(),
      expectedTotalRappen: 0,
      lines: [
        {
          variantId: '30',
          quantity: 1,
          discount: { kind: 'percent' as const, basisPoints: 10000 },
        },
      ],
      reason: 'Geschenk',
    };
    const free = await stripePos.startPayment(gift, 'u', creds, mobile, true);
    expect(free).toMatchObject({ status: 'succeeded', amountRappen: 0 });
    expect(free.receipt?.payableRappen).toBe(0);
    // A retry after a lost answer gets the same receipt; another sale with the id does not.
    expect((await stripePos.startPayment(gift, 'u', creds, mobile, true)).receipt).toEqual(
      free.receipt,
    );
    await expect(
      stripePos.startPayment({ ...gift, reason: 'Anders' }, 'u', creds, mobile, true),
    ).rejects.toThrow('receipt id already used');
    expect(stripe.intents.size).toBe(1);

    // TWINT: a QR code with Stripe's payment page; cancelled, nothing is booked.
    const twint = { ...sale, id: randomUUID(), payment: 'twint' as const };
    await expect(stripePos.startPayment(twint, 'u', creds, mobile)).rejects.toThrow(
      'POS_PUBLIC_URL',
    );
    const qr = await twintPos.startPayment(twint, 'u', creds, mobile);
    expect(qr).toMatchObject({ status: 'pending', qrUrl: 'https://pay.example/twint' });
    expect((await twintPos.cancelPayment(twint.id, mobile)).status).toBe('failed');
    expect(await stripePos.receiptByNumber(number)).not.toBeNull();
    // Background: a payment no till asks about is cancelled after 30 minutes; a refund that
    // Stripe reports failed after it succeeded is recorded as failed.
    const left = { ...twint, id: randomUUID() };
    await twintPos.startPayment(left, 'u', creds, mobile);
    (stripe.refunds[0] as { status: string }).status = 'failed';
    await twintPos.sweepPayments(new Date(Date.now() + 10 * 60_000));
    expect((await twintPos.paymentState(left.id, mobile)).status).toBe('pending');
    await twintPos.sweepPayments(new Date(Date.now() + 7 * 3600_000));
    expect((await twintPos.paymentState(left.id, mobile)).status).toBe('failed');
    const doc = await twintPos.receiptDocument(counter.number, {
      registerId: mobile,
      anyRegister: true,
    });
    expect(doc?.document.refund).toBe('failed');
    // The books took the refund as paid back: a correcting entry, once.
    const books = new BookkeepingService(db, { ...env, ...ACCOUNTS }, null);
    const today = swissDate(new Date());
    expect(await books.day(today)).toContainEqual(
      expect.objectContaining({ kind: 'correction', id: refund.id, amountRappen: 1990 }),
    );
    expect(await books.dayCsv(today)).toContain(`zero7 refund ${refund.id};1090;;19.90;;`);
    await twintPos.sweepPayments(new Date(Date.now() + 14 * 3600_000));
    expect(
      (await pool.query(`SELECT 1 FROM "refund_correction" WHERE "receipt_id" = $1`, [refund.id]))
        .rowCount,
    ).toBe(1);
    // Closing the session settles running payments: a pending one is cancelled.
    const open = { ...twint, id: randomUUID() };
    await twintPos.startPayment(open, 'u', creds, mobile);
    await twintPos.closeSession(sessionId, 0, 'u', mobile);
    expect((await twintPos.paymentState(open.id, mobile)).status).toBe('failed');
  });
});
