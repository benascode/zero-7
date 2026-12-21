import { dummyPaymentHandler, LanguageCode, PaymentMethodHandler } from '@vendure/core';
import { env } from '../../env';

/**
 * Demo payment (no real money) under the code of Vendure's dummy handler, so payment methods
 * created by populate keep working. It settles only while PAYMENT_DEMO is set: a database
 * from a demo keeps its enabled method, but after switching to real payments it declines.
 */
export const demoPaymentHandler = new PaymentMethodHandler({
  code: dummyPaymentHandler.code,
  description: [
    { languageCode: LanguageCode.de, value: 'Demo-Zahlung (nur mit PAYMENT_DEMO)' },
    { languageCode: LanguageCode.en, value: 'Demo payment (only with PAYMENT_DEMO)' },
  ],
  args: { automaticSettle: { type: 'boolean', defaultValue: true } },
  createPayment: (_ctx, _order, amount) =>
    env.PAYMENT_DEMO
      ? { amount, state: 'Settled' as const, transactionId: `demo-${Date.now()}` }
      : { amount, state: 'Declined' as const, errorMessage: 'demo payment is switched off' },
  settlePayment: () => ({ success: env.PAYMENT_DEMO }),
  createRefund: () => ({ state: 'Settled' as const }),
});
