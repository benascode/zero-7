import { z } from 'zod';

/** Amount in Rappen (ADR-0004): a non-negative integer, never a float. */
const rappen = z.number().int().nonnegative();
// As long as Vendure's SKU column (varchar 255).
export const sku = z.string().min(1).max(255);
/**
 * Vendure product variant id in canonical form ("12", never "012"): one variant, one key.
 * Within PostgreSQL's integer range, the type of Vendure's id columns.
 */
export const variantId = z
  .string()
  .regex(/^[1-9]\d{0,9}$/, 'canonical variant id')
  .refine((id) => Number(id) <= 2_147_483_647, 'variant id out of range');
const quantity = z.number().int().positive();

/** Stock locations of the store (specification phase 2, E2). */
export const stockLocation = z.enum(['shop', 'storeroom']);

/** Where commerce allocated the stock (online orders); unallocated rest: default location. */
const locations = z
  .array(z.object({ location: stockLocation, quantity }))
  .max(2)
  .optional();

/** The located units of a line never exceed its quantity. */
const locatedWithin = (l: { quantity: number; locations?: { quantity: number }[] }) =>
  (l.locations ?? []).reduce((sum, x) => sum + x.quantity, 0) <= l.quantity;

const saleLine = z
  .object({
    sku,
    variantId,
    quantity,
    /** Price paid per unit incl. VAT, after discounts. */
    unitPriceRappen: rappen,
    /** Price paid for the whole line incl. VAT, after discounts (not always quantity × unit price). */
    lineTotalRappen: rappen.optional(),
    /** Product name in the order language, for receipts and confirmations. */
    name: z.string().min(1).max(200).optional(),
    locations,
  })
  .refine(locatedWithin, 'located units exceed the line quantity');
const stockLine = z.object({ sku, variantId, quantity });

/** Only what a notification needs; no addresses, no payment data. */
export const customer = z.object({
  email: z.email(),
  firstName: z.string().max(100).optional(),
  locale: z.enum(['de', 'en', 'fr', 'it']).default('de'),
});

/** Signed amount in Rappen: counter-receipts (storno, return) carry negative amounts. */
const signedRappen = z.number().int();

/**
 * A receipt as printed and sent by e-mail: everything Swiss VAT law asks of a receipt
 * (seller with UID, date, goods, amounts, VAT rate and amount per rate), so printer and
 * mail need no other data. Lines refer to the VAT summary by code (A, B, ...).
 */
export const receiptDocument = z.object({
  store: z.object({
    name: z.string().min(1).max(200),
    address: z.string().max(300).optional(),
    uid: z.string().max(40).optional(),
    phone: z.string().max(40).optional(),
    email: z.email().optional(),
  }),
  number: z.string().min(1).max(20),
  kind: z.enum(['sale', 'storno', 'return']),
  /** Counter-receipts: the receipt they refund. */
  originalNumber: z.string().min(1).max(20).optional(),
  createdAt: z.iso.datetime({ offset: true }),
  register: z.string().max(100).optional(),
  lines: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        quantity,
        unitPriceRappen: rappen,
        /** Before and after discounts, signed like the receipt. */
        grossRappen: signedRappen,
        discountRappen: signedRappen,
        netRappen: signedRappen,
        /** Refers to the VAT summary; empty if the seller is not registered for VAT. */
        vatCode: z.string().max(1),
      }),
    )
    .min(1)
    .max(100),
  discountRappen: signedRappen,
  totalRappen: signedRappen,
  roundingRappen: signedRappen,
  payableRappen: signedRappen,
  payment: z.enum(['cash', 'card', 'twint']),
  /** Cash sales: the amount handed over and the change given back. */
  tenderedRappen: rappen.optional(),
  changeRappen: rappen.optional(),
  /** Counter-receipts of Stripe payments: the refund is still pending or was refused. */
  refund: z.enum(['pending', 'failed']).optional(),
  /** Card on a reader: what a card receipt must show (brand, last digits, EMV data). */
  card: z
    .object({
      brand: z.string().max(40),
      last4: z.string().max(4),
      application: z.string().max(60).optional(),
      aid: z.string().max(40).optional(),
      accountType: z.string().max(20).optional(),
    })
    .optional(),
  vat: z
    .array(
      z.object({
        code: z.string().length(1),
        rateBp: z.number().int().nonnegative(),
        grossRappen: signedRappen,
        vatRappen: signedRappen,
      }),
    )
    .max(10),
});

/**
 * Every event type with its current version and payload schema. The event type
 * is also the NATS subject: `<service>.<entity>.<verb>`. A breaking payload
 * change needs a new version; consumers ignore versions they do not know.
 */
export const events = {
  'commerce.order.placed': {
    version: 1,
    data: z.object({
      orderCode: z.string().min(1),
      channel: z.enum(['web', 'pos']),
      lines: z.array(saleLine).min(1),
      totalRappen: rappen,
      /** Shipping incl. VAT, part of totalRappen. */
      shippingRappen: rappen.optional(),
      customer: customer.optional(),
    }),
  },
  /** Items added to a placed order (Vendure order modification); reductions are cancellations. */
  'commerce.order.modified': {
    version: 1,
    data: z.object({
      orderCode: z.string().min(1),
      lines: z
        .array(
          stockLine
            .extend({ locations })
            .refine(locatedWithin, 'located units exceed the line quantity'),
        )
        .min(1),
    }),
  },
  'commerce.order.cancelled': {
    version: 1,
    data: z.object({
      orderCode: z.string().min(1),
      lines: z.array(stockLine),
      /** When the order was placed: tells inventory whether its sale predates the cutover. */
      placedAt: z.iso.datetime({ offset: true }).optional(),
    }),
  },
  /**
   * A staff sign-out or a change of roles or administrators: the services drop their
   * cached staff sessions at once instead of waiting for the cache to expire.
   */
  'commerce.staff.changed': {
    version: 1,
    data: z.object({ reason: z.enum(['logout', 'role', 'administrator']) }),
  },
  'inventory.stock.changed': {
    version: 1,
    data: z.object({
      sku,
      variantId,
      /** Per variant, strictly increasing: consumers ignore older snapshots (redelivery, reordering). */
      revision: z.number().int().positive(),
      reason: z.enum(['sale', 'return', 'receipt', 'transfer', 'stocktake', 'correction']),
      onHand: z.array(z.object({ location: stockLocation, quantity: z.number().int() })).min(1),
      /**
       * Online-order units (placed and added) booked so far for this variant, a running
       * total. Commerce subtracts the units it allocated but inventory has not booked yet.
       */
      onlineSold: z.number().int().nonnegative().optional(),
    }),
  },
  'inventory.reorder.required': {
    version: 1,
    data: z.object({
      sku,
      variantId,
      onHand: z.number().int(),
      minimum: z.number().int().nonnegative(),
    }),
  },
  'pos.receipt.completed': {
    version: 1,
    data: z.object({
      receiptNumber: z.string().min(1),
      sessionId: z.string().min(1),
      location: stockLocation,
      lines: z.array(saleLine).min(1),
      totalRappen: rappen,
      payment: z.enum(['cash', 'card', 'twint']),
    }),
  },
  /** Storno or return at the till: the units go back into stock at the till's location. */
  'pos.receipt.refunded': {
    version: 1,
    data: z.object({
      receiptNumber: z.string().min(1),
      originalReceiptNumber: z.string().min(1),
      kind: z.enum(['storno', 'return']),
      sessionId: z.string().min(1),
      location: stockLocation,
      lines: z.array(saleLine).min(1),
      /** Amount paid back (positive). */
      totalRappen: rappen,
      payment: z.enum(['cash', 'card', 'twint']),
    }),
  },
  /** The till asked to send a receipt by e-mail; the notification service sends it. */
  'pos.receipt.emailed': {
    version: 1,
    data: z.object({
      to: z.email().max(254),
      locale: z.enum(['de', 'en', 'fr', 'it']),
      receipt: receiptDocument,
    }),
  },
} as const;

export type EventType = keyof typeof events;
export type EventData<T extends EventType> = z.output<(typeof events)[T]['data']>;
export type EventInput<T extends EventType> = z.input<(typeof events)[T]['data']>;

/** Lookup without dynamic property access on a plain object. */
const definitions: ReadonlyMap<string, { version: number; data: z.ZodType }> = new Map(
  Object.entries(events),
);

export function isEventType(value: string): value is EventType {
  return definitions.has(value);
}

export function definitionOf(type: EventType): { version: number; data: z.ZodType } {
  const def = definitions.get(type);
  if (!def) {
    throw new Error(`unknown event type ${type}`);
  }
  return def;
}
export type ReceiptDocument = z.output<typeof receiptDocument>;
