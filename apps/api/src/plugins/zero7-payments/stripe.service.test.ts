import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({
  env: { STRIPE_SECRET_KEY: 'sk_test_unit', STRIPE_WEBHOOK_SECRET: 'whsec_unit' },
  IS_DEV: true,
}));

const { checkIntent, PaymentProcessingError, StripeService } = await import('./stripe.service');
const { wantedPaymentMethods } = await import('../../scripts/checkout');

const order = { code: 'ABC123', currencyCode: 'CHF' } as const;
const intent = {
  status: 'succeeded' as const,
  amount: 12990,
  currency: 'chf',
  metadata: { orderCode: 'ABC123', channel: 'shop', locale: 'fr' },
  payment_method_types: ['twint'],
};

describe('checkIntent', () => {
  it('accepts a succeeded intent of exactly this order', () => {
    expect(checkIntent(intent, order, 12990, 'shop')).toEqual({ ok: true, method: 'twint' });
  });

  it('refuses another order, channel, amount, currency or status', () => {
    const no = (i: object, amount = 12990, channel = 'shop') =>
      checkIntent({ ...intent, ...i }, order, amount, channel).ok;
    expect(no({ metadata: { orderCode: 'OTHER', channel: 'shop' } })).toBe(false);
    expect(no({}, 12990, '__default_channel__')).toBe(false);
    expect(no({}, 100)).toBe(false);
    expect(no({ currency: 'eur' })).toBe(false);
    expect(no({ status: 'requires_payment_method' })).toBe(false);
    // Refunded (a superseded intent): still "succeeded" at Stripe, but not usable.
    expect(no({ latest_charge: { refunded: true, amount_refunded: 12990 } })).toBe(false);
    expect(no({ latest_charge: { refunded: false, amount_refunded: 100 } })).toBe(false);
    expect(no({ latest_charge: { refunded: false, amount_refunded: 0 } })).toBe(true);
    expect(checkIntent({ ...intent, status: 'processing' }, order, 12990, 'shop')).toMatchObject({
      ok: false,
      pending: true,
    });
  });
});

describe('StripeService', () => {
  it('creates one intent per order total and verifies by id', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'pi_1' });
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'pi_1',
        status: 'requires_payment_method',
        client_secret: 'pi_1_secret_x',
      })
      .mockResolvedValue(intent);
    const s = new StripeService();
    s.useClient({
      paymentIntents: { create, retrieve },
      refunds: { create: vi.fn() },
      webhooks: { constructEvent: vi.fn() },
    });
    expect(await s.createIntent(order, 12990, 'shop', 'fr')).toBe('pi_1_secret_x');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: 12990,
        currency: 'chf',
        automatic_payment_methods: { enabled: true },
        metadata: { orderCode: 'ABC123', channel: 'shop', locale: 'fr' },
      }),
      { idempotencyKey: 'zero7-pi-ABC123-12990-fr' },
    );
    expect(await s.verify('pi_1', order, 12990, 'shop')).toMatchObject({ ok: true });
    // No Stripe call for ids that cannot be payment intents.
    expect(await s.verify({ id: 'pi_1' }, order, 12990, 'shop')).toMatchObject({ ok: false });
    expect(await s.verify('ch_1', order, 12990, 'shop')).toMatchObject({ ok: false });
    expect(retrieve).toHaveBeenCalledTimes(2); // current state at creation, then verify
    expect(retrieve).toHaveBeenLastCalledWith('pi_1', { expand: ['latest_charge'] });
  });

  it('accepts webhook calls only with a valid signature', () => {
    const s = new StripeService();
    const payload = JSON.stringify({
      id: 'evt_1',
      object: 'event',
      type: 'payment_intent.succeeded',
    });
    const header = new Stripe('sk_test_unit').webhooks.generateTestHeaderString({
      payload,
      secret: 'whsec_unit',
    });
    expect(s.event(Buffer.from(payload), header).type).toBe('payment_intent.succeeded');
    expect(() => s.event(Buffer.from(payload.replace('evt_1', 'evt_2')), header)).toThrow();
  });
});

describe('payment methods of the shop', () => {
  it('switches Stripe and the demo payment on from the environment', () => {
    const m = wantedPaymentMethods({ stripe: true, demo: false });
    expect(m.map((w) => [w.code, w.handler.code, w.enabled])).toEqual([
      ['stripe', 'zero7-stripe', true],
      ['demo', 'dummy-payment-handler', false],
    ]);
    expect(m[1]!.handler.arguments).toEqual([{ name: 'automaticSettle', value: 'true' }]);
  });
});

describe('StripeService.createIntent', () => {
  it('starts a new intent when the keyed one was refunded (replayed creation)', async () => {
    // Stripe replays the creation response for the key; only retrieve shows the new state.
    const create = vi
      .fn()
      .mockResolvedValueOnce({ id: 'pi_old', status: 'requires_payment_method' })
      .mockResolvedValueOnce({ id: 'pi_new', status: 'requires_payment_method' });
    const retrieve = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'pi_old',
        status: 'succeeded',
        latest_charge: { refunded: true, amount_refunded: 12990 },
      })
      .mockResolvedValueOnce({
        id: 'pi_new',
        status: 'requires_payment_method',
        client_secret: 'pi_new_secret',
      });
    const s = new StripeService();
    s.useClient({
      paymentIntents: { create, retrieve },
      refunds: { create: vi.fn() },
      webhooks: { constructEvent: vi.fn() },
    });
    const order = { code: 'ABC123', currencyCode: 'CHF' } as never;
    expect(await s.createIntent(order, 12990, 'shop', 'de')).toBe('pi_new_secret');
    // The successor has a stable key of its own: a reload returns it, not a third intent.
    expect(create.mock.calls[1]![1]).toEqual({ idempotencyKey: 'zero7-pi-after-pi_old' });
  });

  it('offers no second payment while a paid intent waits for its webhook', async () => {
    const s = new StripeService();
    const create = vi.fn().mockResolvedValue({ id: 'pi_paid' });
    s.useClient({
      paymentIntents: {
        create,
        retrieve: vi.fn().mockResolvedValue({
          id: 'pi_paid',
          status: 'succeeded',
          latest_charge: { refunded: false, amount_refunded: 0 },
        }),
      },
      refunds: { create: vi.fn() },
      webhooks: { constructEvent: vi.fn() },
    });
    const order = { code: 'ABC123', currencyCode: 'CHF' } as never;
    await expect(s.createIntent(order, 12990, 'shop', 'de')).rejects.toThrow(
      PaymentProcessingError,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });
});
