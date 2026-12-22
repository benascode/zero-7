import Stripe from 'stripe';

/**
 * Card and TWINT payments at the till through Stripe (ADR-0009): card on a Stripe
 * Terminal reader per register (server-driven: the pos service sends the PaymentIntent to
 * the reader, no SDK on the device), TWINT as a QR code the customer scans. Without
 * STRIPE_SECRET_KEY the till books card and TWINT as paid on an external terminal, as
 * before. In test mode (sk_test_/rk_test_) a simulated reader stands in for the hardware.
 */

/** The parts of the Stripe client the pos service uses (replaced by a fake in tests). */
export type StripeApi = Pick<Stripe, 'paymentIntents' | 'refunds' | 'terminal' | 'testHelpers'>;

export type CardMethod = 'card' | 'twint';

/** What the till shows while a payment runs. */
export interface PaymentState {
  receiptId: string;
  method: CardMethod;
  amountRappen: number;
  status: 'pending' | 'succeeded' | 'failed';
  /** TWINT: Stripe's payment page; the QR code sends the customer's phone there. */
  qrUrl?: string;
  /** Card: the reader is not working on this payment (send it again). */
  readerIdle?: boolean;
  /** Why the payment failed (Stripe's message, e.g. card declined). */
  error?: string;
  /** Succeeded: the receipt the pos service booked for it. */
  receipt?: { number: string; payableRappen: number };
}

export class CardPayments {
  private client: StripeApi | null;
  /** Fixed at start: test keys (or a fake in tests) mean simulated readers and test cards. */
  readonly testMode: boolean;
  readonly enabled: boolean;

  constructor(
    private readonly secretKey: string | undefined,
    fake?: StripeApi,
  ) {
    this.client = fake ?? null;
    this.enabled = !!secretKey || !!fake;
    this.testMode = fake ? true : /^(sk|rk)_test_/.test(secretKey ?? '');
  }

  stripe(): StripeApi {
    if (!this.client) {
      if (!this.secretKey) throw new Error('Stripe is not configured (STRIPE_SECRET_KEY)');
      this.client = new Stripe(this.secretKey, {
        maxNetworkRetries: 2,
        timeout: 20_000,
        appInfo: { name: 'zero-7 pos' },
      });
    }
    return this.client;
  }
}

type IntentView = Pick<
  Stripe.PaymentIntent,
  'id' | 'status' | 'amount' | 'next_action' | 'last_payment_error'
>;

/** The intent as the till sees it while it is not booked (amounts: verifyIntent). */
export function stateOf(receiptId: string, method: CardMethod, intent: IntentView): PaymentState {
  const base = { receiptId, method, amountRappen: intent.amount };
  if (intent.status === 'succeeded') return { ...base, status: 'succeeded' };
  if (intent.status === 'canceled') return { ...base, status: 'failed', error: 'canceled' };
  const url = intent.next_action?.redirect_to_url?.url;
  return { ...base, status: 'pending', ...(url && { qrUrl: url }) };
}

/** A declined attempt: the intent waits for another payment method. */
export function declineOf(intent: IntentView): string | null {
  if (intent.status !== 'requires_payment_method' || !intent.last_payment_error) return null;
  return intent.last_payment_error.message ?? intent.last_payment_error.code ?? 'declined';
}

function refunded(intent: { latest_charge?: Stripe.PaymentIntent['latest_charge'] }): boolean {
  const charge = intent.latest_charge;
  return typeof charge === 'object' && !!charge && (charge.refunded || charge.amount_refunded > 0);
}

/**
 * A receipt is booked as paid only for an intent that succeeded for exactly this receipt,
 * amount and currency, with the money received and not refunded meanwhile.
 */
export function verifyIntent(
  intent: Pick<
    Stripe.PaymentIntent,
    'status' | 'amount' | 'amount_received' | 'currency' | 'metadata'
  > & { latest_charge?: Stripe.PaymentIntent['latest_charge'] },
  receiptId: string,
  amountRappen: number,
): string | null {
  if (intent.metadata.zero7ReceiptId !== receiptId) return 'payment is for another receipt';
  if (intent.currency !== 'chf' || intent.amount !== amountRappen) {
    return 'payment amount does not match';
  }
  if (intent.status !== 'succeeded' || intent.amount_received !== amountRappen) {
    return 'payment not completed';
  }
  if (refunded(intent)) return 'payment was refunded';
  return null;
}

/** What the register's reader does with this intent. */
export type ReaderWork =
  { state: 'busy' } | { state: 'failed'; message: string } | { state: 'done' } | { state: 'idle' };

export function readerWork(
  reader: Pick<Stripe.Terminal.Reader, 'action'>,
  intentId: string,
): ReaderWork {
  const action = reader.action;
  const target = action?.process_payment_intent?.payment_intent;
  const id = typeof target === 'string' ? target : target?.id;
  if (!action || id !== intentId) return { state: 'idle' };
  if (action.status === 'in_progress') return { state: 'busy' };
  if (action.status === 'failed') {
    return { state: 'failed', message: action.failure_message ?? action.failure_code ?? 'failed' };
  }
  return { state: 'done' };
}

/** Errors that say the reader did not take the payment (it is safe to start again). */
export function readerRefused(err: unknown): boolean {
  return (
    err instanceof Stripe.errors.StripeInvalidRequestError &&
    ['terminal_reader_offline', 'terminal_reader_busy', 'resource_missing'].includes(err.code ?? '')
  );
}

/** What a card receipt must show for a reader payment (Stripe Terminal receipt rules). */
export interface CardDetails {
  brand: string;
  last4: string;
  /** EMV application name, application id (AID) and account type, when the card has them. */
  application?: string;
  aid?: string;
  accountType?: string;
}

export function cardDetails(intent: {
  latest_charge?: Stripe.PaymentIntent['latest_charge'];
}): CardDetails | undefined {
  const charge = intent.latest_charge;
  const card = typeof charge === 'object' ? charge?.payment_method_details?.card_present : null;
  if (!card) return undefined;
  const receipt = card.receipt;
  return {
    brand: (card.brand ?? 'card').slice(0, 40),
    last4: (card.last4 ?? '').slice(0, 4),
    ...(receipt?.application_preferred_name && {
      application: receipt.application_preferred_name.slice(0, 60),
    }),
    ...(receipt?.dedicated_file_name && { aid: receipt.dedicated_file_name.slice(0, 40) }),
    ...(receipt?.account_type && { accountType: receipt.account_type.slice(0, 20) }),
  };
}
