import { Mutation, Resolver } from '@nestjs/graphql';
import {
  ActiveOrderService,
  Allow,
  Ctx,
  Permission,
  RequestContext,
  UserInputError,
} from '@vendure/core';
import { PAYMENT_PROCESSING, PaymentProcessingError, StripeService } from './stripe.service';

/** Shop API: the PaymentIntent of the active order for the Payment Element. */
@Resolver()
export class StripeResolver {
  constructor(
    private readonly stripe: StripeService,
    private readonly activeOrders: ActiveOrderService,
  ) {}

  @Mutation()
  @Allow(Permission.Owner)
  async createStripePaymentIntent(@Ctx() ctx: RequestContext): Promise<string> {
    if (!this.stripe.configured) throw new UserInputError('Stripe is not configured');
    const order = await this.activeOrders.getActiveOrder(ctx, undefined);
    if (!order) throw new UserInputError('no active order');
    // The total is fixed only once the order waits for payment.
    if (order.state !== 'ArrangingPayment') {
      throw new UserInputError('order is not ready for payment');
    }
    if (order.totalWithTax <= 0) throw new UserInputError('order total must be positive');
    try {
      return await this.stripe.createIntent(
        order,
        order.totalWithTax,
        ctx.channel.token,
        ctx.languageCode,
      );
    } catch (err) {
      // Paid already, the webhook completes the order: the shop shows "processing".
      if (err instanceof PaymentProcessingError) throw new UserInputError(PAYMENT_PROCESSING);
      throw err;
    }
  }
}
