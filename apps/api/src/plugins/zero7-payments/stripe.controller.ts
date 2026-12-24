import { Controller, Headers, HttpCode, Post, Req, Res } from '@nestjs/common';
import {
  LanguageCode,
  Logger,
  Order,
  OrderService,
  RequestContextService,
  TransactionalConnection,
} from '@vendure/core';
import type { Request, Response } from 'express';
import type Stripe from 'stripe';
import { STRIPE_METHOD_CODE, StripeService } from './stripe.service';

const LOG = 'Zero7Payments';
const SHOP_LANGUAGES = [LanguageCode.de, LanguageCode.en, LanguageCode.fr, LanguageCode.it];

/**
 * Stripe webhook (/payments/stripe): finishes orders whose payment succeeded outside the
 * browser (TWINT app, a closed tab after a redirect). The signature over the raw body is
 * checked with STRIPE_WEBHOOK_SECRET; the payment is verified again like one from the shop.
 * A succeeded payment that no longer fits its order (the cart changed after another tab
 * started paying, or the order was already paid) is refunded. Failures answer 500, so
 * Stripe delivers the event again.
 */
@Controller('payments')
export class StripeController {
  constructor(
    private readonly stripe: StripeService,
    private readonly orders: OrderService,
    private readonly contexts: RequestContextService,
    private readonly connection: TransactionalConnection,
  ) {}

  @Post('stripe')
  @HttpCode(200)
  async webhook(
    @Headers('stripe-signature') signature: string | undefined,
    @Req() req: Request & { rawBody?: Buffer },
    @Res() res: Response,
  ): Promise<void> {
    let event: Stripe.Event;
    try {
      if (!signature || !req.rawBody) throw new Error('missing signature or body');
      event = this.stripe.event(req.rawBody, signature);
    } catch (err) {
      Logger.warn(`rejected webhook: ${(err as Error).message}`, LOG);
      res.status(400).json({ received: false });
      return;
    }
    if (event.type === 'payment_intent.succeeded') {
      try {
        await this.settle(event.data.object);
      } catch (err) {
        Logger.error(`webhook ${event.id} failed, Stripe retries: ${(err as Error).message}`, LOG);
        res.status(500).json({ received: false });
        return;
      }
    }
    res.json({ received: true });
  }

  private async settle(intent: Stripe.PaymentIntent): Promise<void> {
    const { orderCode, channel, locale } = intent.metadata ?? {};
    if (!orderCode || !channel) return;
    const ctx = await this.contexts.create({
      apiType: 'admin',
      channelOrToken: channel,
      // The confirmation e-mail goes out in the language the customer paid in.
      languageCode: SHOP_LANGUAGES.find((l) => l === locale) ?? LanguageCode.de,
    });
    const { outcome, refund } = await this.connection.withTransaction(ctx, async (tx) => {
      // The row lock orders this against the shop adding the same payment.
      const locked = await this.connection.getRepository(tx, Order).findOne({
        where: { code: orderCode },
        lock: { mode: 'pessimistic_write' },
      });
      if (!locked) return { outcome: 'unknown' as const };
      const order = await this.orders.findOne(tx, locked.id, ['payments']);
      if (!order) return { outcome: 'unknown' as const };
      if (order.payments?.some((p) => p.transactionId === intent.id && p.state !== 'Declined')) {
        return { outcome: 'already' as const }; // paid through the shop
      }
      if (order.state === 'ArrangingPayment') {
        const result = await this.orders.addPaymentToOrder(tx, order.id, {
          method: STRIPE_METHOD_CODE,
          metadata: { paymentIntentId: intent.id },
        });
        if (!('errorCode' in result)) return { outcome: 'paid' as const };
        // Declined (amount changed meanwhile) or the order changed while paying (an expired
        // coupon removed): the recalculated order is committed, the payment refunded.
        Logger.warn(`order ${orderCode}: payment ${intent.id} not added: ${result.message}`, LOG);
      }
      // Refunded while the lock is held: the shop cannot add this payment in between (it
      // checks the charge for refunds under the same lock). A failed call rolls back and
      // Stripe retries the event; the key makes the retry return the same refund.
      const refund = await this.stripe.refund(intent.id, intent.amount, `superseded-${intent.id}`);
      return { outcome: 'superseded' as const, refund };
    });
    if (refund) {
      if (refund.status === 'failed' || refund.status === 'canceled') {
        Logger.error(
          `order ${orderCode}: refund ${refund.id} of payment ${intent.id} ${refund.status}: refund it in the Stripe dashboard`,
          LOG,
        );
      } else {
        Logger.warn(
          `order ${orderCode}: payment ${intent.id} no longer fits the order, refund ${refund.id} ${refund.status}`,
          LOG,
        );
      }
    } else if (outcome === 'paid') {
      Logger.info(`order ${orderCode}: paid through the Stripe webhook`, LOG);
    } else if (outcome === 'unknown') {
      Logger.warn(`payment ${intent.id} for unknown order ${orderCode}`, LOG);
    }
  }
}
