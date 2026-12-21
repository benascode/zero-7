import { Injectable } from '@nestjs/common';
import type { Order } from '@vendure/core';
import Stripe from 'stripe';
import { env } from '../../env';

/** Code of the payment method in the shop (populate creates it) and of its handler. */
export const STRIPE_METHOD_CODE = 'stripe';
export const STRIPE_HANDLER_CODE = 'zero7-stripe';
/** Reason for a payment Stripe has not finished; the shop shows it as processing. */
export const PAYMENT_PROCESSING = 'payment is still processing';

/** The parts of the Stripe client this plugin uses (replaced by a fake in tests). */
export interface StripeClient {
  paymentIntents: {
    create(
      params: Stripe.PaymentIntentCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.PaymentIntent>;
    retrieve(
      id: string,
      params?: Stripe.PaymentIntentRetrieveParams,
    ): Promise<Stripe.PaymentIntent>;
  };
  refunds: {
    create(
      params: Stripe.RefundCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Refund>;
  };
  webhooks: {
    constructEvent(payload: Buffer, header: string, secret: string): Stripe.Event;
  };
}

export type Verification =
  { ok: true; method: string } | { ok: false; reason: string; pending?: boolean };

type OrderRef = Pick<Order, 'code' | 'currencyCode'>;

/**
 * Stripe payments with the Payment Element (no card data passes through zero-7). The shop
 * gets a PaymentIntent for the exact order total; a payment is accepted only when Stripe
 * reports that intent as succeeded for this order, channel, amount and currency.
 */
@Injectable()
export class StripeService {
  private client: StripeClient | null = null;

  get configured(): boolean {
    return !!env.STRIPE_SECRET_KEY;
  }

  /** Replaces the client (tests). */
  useClient(client: StripeClient): void {
    this.client = client;
  }

  private stripe(): StripeClient {
    if (!this.client) {
      if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe is not configured (STRIPE_SECRET_KEY)');
      // The SDK pins its API version; retries cover short network failures.
      this.client = new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 2, timeout: 20_000 });
    }
    return this.client;
  }

  /**
   * The PaymentIntent for the order's current total. The idempotency key makes a repeated
   * call (reload, second tab) return the same intent; a changed total gets a new one, and
   * a superseded intent that is paid anyway is refunded by the webhook. An intent that
   * succeeded before its order was paid (webhook pending) throws PaymentProcessingError.
   */
  async createIntent(
    order: OrderRef,
    amount: number,
    channelToken: string,
    languageCode: string,
  ): Promise<string> {
    const params: Stripe.PaymentIntentCreateParams = {
      amount,
      currency: order.currencyCode.toLowerCase(),
      automatic_payment_methods: { enabled: true },
      // The language lets the webhook complete the order in the customer's language.
      metadata: { orderCode: order.code, channel: channelToken, locale: languageCode },
      description: `zero-7 ${order.code}`,
    };
    // Stripe replays the first response for a key (status as created), so the current
    // state comes from retrieve. A paid intent that was refunded (superseded) or a
    // cancelled one gets a successor with its own stable key; a few rounds at most.
    let key = `zero7-pi-${order.code}-${amount}-${languageCode}`;
    let intent: Stripe.PaymentIntent | undefined;
    for (let round = 0; round < 3; round++) {
      const created = await this.stripe().paymentIntents.create(params, { idempotencyKey: key });
      intent = await this.stripe().paymentIntents.retrieve(created.id, {
        expand: ['latest_charge'],
      });
      if (intent.status === 'succeeded' && !refunded(intent)) {
        // Paid, the order not yet (webhook pending): no second payment to offer.
        throw new PaymentProcessingError();
      }
      if (intent.status !== 'succeeded' && intent.status !== 'canceled') break;
      key = `zero7-pi-after-${intent.id}`;
      intent = undefined;
    }
    if (!intent) throw new Error('no usable payment intent for this order');
    if (!intent.client_secret) throw new Error('Stripe returned no client secret');
    return intent.client_secret;
  }

  async verify(
    intentId: unknown,
    order: OrderRef,
    amount: number,
    channelToken: string,
  ): Promise<Verification> {
    if (typeof intentId !== 'string' || !/^pi_\w+$/.test(intentId)) {
      return { ok: false, reason: 'missing or invalid payment intent' };
    }
    const intent = await this.stripe().paymentIntents.retrieve(intentId, {
      expand: ['latest_charge'],
    });
    return checkIntent(intent, order, amount, channelToken);
  }

  /**
   * Refund of a settled payment. Network retries carry the SDK's own idempotency key; give
   * `key` only for a refund that must happen once per payment (a superseded intent).
   */
  async refund(intentId: string, amount: number, key?: string): Promise<Stripe.Refund> {
    return this.stripe().refunds.create(
      { payment_intent: intentId, amount },
      key ? { idempotencyKey: `zero7-refund-${key}` } : undefined,
    );
  }

  /** Verifies the signature of a webhook call and returns its event. */
  event(rawBody: Buffer, signature: string): Stripe.Event {
    if (!env.STRIPE_WEBHOOK_SECRET) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
    return this.stripe().webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
  }
}

/** The order's payment succeeded at Stripe; the webhook completes the order shortly. */
export class PaymentProcessingError extends Error {
  constructor() {
    super(PAYMENT_PROCESSING);
  }
}

function refunded(intent: { latest_charge?: Stripe.PaymentIntent['latest_charge'] }): boolean {
  const charge = intent.latest_charge;
  return typeof charge === 'object' && !!charge && (charge.refunded || charge.amount_refunded > 0);
}

/** The checks of a PaymentIntent against the order (pure, unit-tested). */
export function checkIntent(
  intent: Pick<
    Stripe.PaymentIntent,
    'status' | 'amount' | 'currency' | 'metadata' | 'payment_method_types'
  > & { latest_charge?: Stripe.PaymentIntent['latest_charge'] },
  order: OrderRef,
  amount: number,
  channelToken: string,
): Verification {
  if (intent.metadata?.orderCode !== order.code || intent.metadata?.channel !== channelToken) {
    return { ok: false, reason: 'payment intent belongs to another order' };
  }
  if (intent.amount !== amount || intent.currency !== order.currencyCode.toLowerCase()) {
    return { ok: false, reason: 'payment intent amount or currency differs from the order' };
  }
  if (intent.status === 'processing') {
    return { ok: false, reason: PAYMENT_PROCESSING, pending: true };
  }
  if (intent.status !== 'succeeded') {
    return { ok: false, reason: `payment not completed (${intent.status})` };
  }
  // A superseded intent stays "succeeded" after its refund: the money is gone.
  if (refunded(intent)) return { ok: false, reason: 'payment was refunded' };
  return { ok: true, method: intent.payment_method_types[0] ?? 'card' };
}
