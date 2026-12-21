import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import gql from 'graphql-tag';
import { stripePaymentHandler } from './stripe-handler';
import { StripeController } from './stripe.controller';
import { StripeResolver } from './stripe.resolver';
import { StripeService } from './stripe.service';

/**
 * Online payment of the shop: Stripe with the Payment Element (cards, TWINT, Apple Pay,
 * Google Pay) without card data in zero-7. Own handler instead of @vendure/payments-plugin
 * (GPL, behind the core version); the secret key stays in the environment, not in the database.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  compatibility: '^3.0.0',
  providers: [StripeService],
  controllers: [StripeController],
  shopApiExtensions: {
    schema: gql`
      extend type Mutation {
        "Client secret of the Stripe PaymentIntent for the active order (state ArrangingPayment)."
        createStripePaymentIntent: String!
      }
    `,
    resolvers: [StripeResolver],
  },
  configuration: (config) => {
    config.paymentOptions.paymentMethodHandlers.push(stripePaymentHandler);
    return config;
  },
})
export class Zero7PaymentsPlugin {}
