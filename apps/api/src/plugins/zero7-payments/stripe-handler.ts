import {
  LanguageCode,
  Order,
  Payment,
  PaymentMethodHandler,
  TransactionalConnection,
  type Injector,
} from '@vendure/core';
import { STRIPE_HANDLER_CODE, StripeService } from './stripe.service';

let stripe: StripeService;
let connection: TransactionalConnection;

/**
 * Payment method handler for Stripe. The shop confirms the payment with Stripe's Payment
 * Element first and then adds it to the order with `metadata.paymentIntentId`; the handler
 * accepts it only if Stripe reports the intent as succeeded for exactly this order.
 */
export const stripePaymentHandler = new PaymentMethodHandler({
  code: STRIPE_HANDLER_CODE,
  description: [
    { languageCode: LanguageCode.de, value: 'Stripe (Karte, TWINT, Apple Pay, Google Pay)' },
    { languageCode: LanguageCode.en, value: 'Stripe (card, TWINT, Apple Pay, Google Pay)' },
  ],
  args: {},
  init(injector: Injector) {
    stripe = injector.get(StripeService);
    connection = injector.get(TransactionalConnection);
  },
  async createPayment(ctx, order, amount, _args, metadata) {
    const intentId: unknown = metadata.paymentIntentId;
    // Shop and webhook may add a payment at once (also two intents of one order): the
    // order row orders them. Vendure read the order and its open amount before this lock,
    // so both are read again under it.
    const locked = await connection
      .getRepository(ctx, Order)
      .findOne({ where: { id: order.id }, lock: { mode: 'pessimistic_write' } });
    if (locked?.state !== 'ArrangingPayment') {
      return { amount, state: 'Declined' as const, errorMessage: 'order is not awaiting payment' };
    }
    const settled = await connection.getRepository(ctx, Payment).count({
      where: { order: { id: order.id }, state: 'Settled' },
    });
    if (settled > 0) {
      return { amount, state: 'Declined' as const, errorMessage: 'payment already added' };
    }
    // One payment covers the whole order: the open amount must still be its current total.
    if (amount !== locked.totalWithTax || locked.currencyCode !== order.currencyCode) {
      return { amount, state: 'Declined' as const, errorMessage: 'order changed while paying' };
    }
    const result = await stripe.verify(intentId, order, amount, ctx.channel.token);
    if (!result.ok) {
      return { amount, state: 'Declined' as const, errorMessage: result.reason };
    }
    return {
      amount,
      state: 'Settled' as const,
      transactionId: intentId as string,
      metadata: { public: { method: result.method } },
    };
  },
  // Payments are created settled: Stripe captured them when the customer confirmed.
  settlePayment: () => ({ success: true }),
  async createRefund(_ctx, _input, amount, _order, payment) {
    if (!payment.transactionId) {
      return { state: 'Failed' as const, metadata: { reason: 'payment without transaction id' } };
    }
    // No own idempotency key: two equal partial refunds are two refunds.
    const refund = await stripe.refund(payment.transactionId, amount);
    return {
      state:
        refund.status === 'succeeded'
          ? ('Settled' as const)
          : refund.status === 'failed'
            ? ('Failed' as const)
            : ('Pending' as const),
      transactionId: refund.id,
    };
  },
});
