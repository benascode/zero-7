import { describe, expect, it } from 'vitest';
import { CardPayments, declineOf, readerWork, stateOf, verifyIntent } from './card-payments.js';

const intent = {
  id: 'pi_1',
  status: 'requires_payment_method' as const,
  amount: 1990,
  amount_received: 0,
  currency: 'chf',
  metadata: { zero7ReceiptId: 'r1' },
  next_action: null,
  last_payment_error: null,
};

describe('CardPayments', () => {
  it('fixes the mode by the key', () => {
    expect(new CardPayments(undefined).enabled).toBe(false);
    expect(new CardPayments('sk_test_x').testMode).toBe(true);
    expect(new CardPayments('rk_test_x').testMode).toBe(true);
    const live = new CardPayments('sk_live_x');
    live.stripe();
    // Creating the client does not switch a live key to test mode.
    expect(live.testMode).toBe(false);
  });
});

describe('stateOf and declineOf', () => {
  it('maps Stripe states to what the till shows', () => {
    expect(stateOf('r1', 'card', intent).status).toBe('pending');
    expect(stateOf('r1', 'card', { ...intent, status: 'succeeded' }).status).toBe('succeeded');
    expect(stateOf('r1', 'card', { ...intent, status: 'canceled' })).toMatchObject({
      status: 'failed',
      error: 'canceled',
    });
    expect(declineOf(intent)).toBeNull();
    expect(
      declineOf({ ...intent, last_payment_error: { message: 'Your card was declined.' } } as never),
    ).toBe('Your card was declined.');
  });

  it('gives TWINT the address for the QR code', () => {
    const state = stateOf('r1', 'twint', {
      ...intent,
      status: 'requires_action',
      next_action: {
        type: 'redirect_to_url',
        redirect_to_url: { url: 'https://x/y', return_url: null },
      },
    });
    expect(state).toMatchObject({ status: 'pending', qrUrl: 'https://x/y' });
  });
});

describe('verifyIntent', () => {
  const paid = { ...intent, status: 'succeeded' as const, amount_received: 1990 };
  it('accepts only the received, unrefunded intent of this receipt and amount in CHF', () => {
    expect(verifyIntent(paid, 'r1', 1990)).toBeNull();
    expect(verifyIntent(paid, 'r2', 1990)).toBe('payment is for another receipt');
    expect(verifyIntent(paid, 'r1', 2000)).toBe('payment amount does not match');
    expect(verifyIntent({ ...paid, currency: 'eur' }, 'r1', 1990)).toBe(
      'payment amount does not match',
    );
    expect(verifyIntent(intent, 'r1', 1990)).toBe('payment not completed');
    expect(
      verifyIntent(
        { ...paid, latest_charge: { refunded: false, amount_refunded: 100 } as never },
        'r1',
        1990,
      ),
    ).toBe('payment was refunded');
  });
});

describe('readerWork', () => {
  const action = (status: string, pi = 'pi_1') => ({
    action: {
      type: 'process_payment_intent',
      status,
      failure_message: 'Card declined',
      process_payment_intent: { payment_intent: pi },
    },
  });
  it('only looks at the action for this intent', () => {
    expect(readerWork({ action: null }, 'pi_1').state).toBe('idle');
    expect(readerWork(action('in_progress', 'pi_2') as never, 'pi_1').state).toBe('idle');
    expect(readerWork(action('in_progress') as never, 'pi_1').state).toBe('busy');
    expect(readerWork(action('failed') as never, 'pi_1')).toEqual({
      state: 'failed',
      message: 'Card declined',
    });
  });
});
