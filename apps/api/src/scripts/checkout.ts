/**
 * Checkout setup of the shop channel (idempotent, run by populate): payment methods from the
 * environment and click & collect. The Stripe secret stays in the environment
 * (STRIPE_SECRET_KEY); the payment method only switches the handler on in the shop.
 */
import {
  type bootstrap,
  Channel,
  ChannelService,
  dummyPaymentHandler,
  LanguageCode,
  PaymentMethod,
  PaymentMethodService,
  ShippingMethod,
  TransactionalConnection,
  type RequestContext,
} from '@vendure/core';
import { env } from '../env';
import { SHOP_CHANNEL_CODE } from '../plugins/zero7-core/channels';
import { STRIPE_HANDLER_CODE, STRIPE_METHOD_CODE } from '../plugins/zero7-payments/stripe.service';

type App = Awaited<ReturnType<typeof bootstrap>>;

export const DEMO_METHOD_CODE = 'demo';

interface Wanted {
  code: string;
  handler: { code: string; arguments: { name: string; value: string }[] };
  enabled: boolean;
  names: Partial<Record<LanguageCode, string>>;
}

export function wantedPaymentMethods(e: { stripe: boolean; demo: boolean }): Wanted[] {
  return [
    {
      code: STRIPE_METHOD_CODE,
      handler: { code: STRIPE_HANDLER_CODE, arguments: [] },
      enabled: e.stripe,
      names: {
        [LanguageCode.de]: 'Karte, TWINT, Apple Pay, Google Pay',
        [LanguageCode.en]: 'Card, TWINT, Apple Pay, Google Pay',
        [LanguageCode.fr]: 'Carte, TWINT, Apple Pay, Google Pay',
        [LanguageCode.it]: 'Carta, TWINT, Apple Pay, Google Pay',
      },
    },
    {
      code: DEMO_METHOD_CODE,
      handler: {
        code: dummyPaymentHandler.code,
        arguments: [{ name: 'automaticSettle', value: 'true' }],
      },
      enabled: e.demo,
      names: {
        [LanguageCode.de]: 'Demo-Zahlung (kein echtes Geld)',
        [LanguageCode.en]: 'Demo payment (no real money)',
        [LanguageCode.fr]: 'Paiement de démonstration (sans argent réel)',
        [LanguageCode.it]: 'Pagamento demo (senza denaro reale)',
      },
    },
  ];
}

export async function ensureCheckout(app: App, ctx: RequestContext): Promise<void> {
  const connection = app.get(TransactionalConnection);
  const channels = app.get(ChannelService);
  const payments = app.get(PaymentMethodService);
  const shop = await connection
    .getRepository(ctx, Channel)
    .findOneOrFail({ where: { code: SHOP_CHANNEL_CODE } });

  const existing = await connection.getRepository(ctx, PaymentMethod).find();
  for (const w of wantedPaymentMethods({
    stripe: !!env.STRIPE_SECRET_KEY,
    demo: env.PAYMENT_DEMO,
  })) {
    const translations = Object.entries(w.names).map(([languageCode, name]) => ({
      languageCode: languageCode as LanguageCode,
      name,
      description: '',
    }));
    const found = existing.find((m) => m.code === w.code);
    const method = found
      ? await payments.update(ctx, {
          id: found.id,
          enabled: w.enabled,
          handler: w.handler,
          translations,
        })
      : await payments.create(ctx, {
          code: w.code,
          enabled: w.enabled,
          handler: w.handler,
          translations,
        });
    await channels.assignToChannels(ctx, PaymentMethod, method.id, [shop.id]);
  }
  // Older installations had a development dummy method: it must not take orders.
  for (const m of existing) {
    if (m.handler.code === dummyPaymentHandler.code && m.code !== DEMO_METHOD_CODE && m.enabled) {
      await payments.update(ctx, { id: m.id, enabled: false });
    }
  }
  // Click & collect (and any other shipping method) is offered in the shop too.
  for (const s of await connection.getRepository(ctx, ShippingMethod).find()) {
    await channels.assignToChannels(ctx, ShippingMethod, s.id, [shop.id]);
  }
}
