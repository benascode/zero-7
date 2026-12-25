import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createEvent, type ReceiptDocument } from '@zero7/contracts';
import {
  exceedsDiscountLimit,
  extractPairingCode,
  normalisePairingCode,
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
  refundAmount,
  truncate,
  DiscountError,
  type Discount,
  type Locale,
} from '@zero7/shared';
import { enqueue, type Sql } from '@zero7/messaging';
import type { Db } from '@zero7/service-kit';
import Stripe from 'stripe';
import {
  CardPayments,
  declineOf,
  readerRefused,
  readerWork,
  cardDetails,
  stateOf,
  verifyIntent,
  type CardDetails,
  type CardMethod,
  type PaymentState,
  type StripeApi,
} from './card-payments.js';
import type { Catalog } from './catalog.js';
import type { Env } from './env.js';
import { entryHash, GENESIS_HASH, verifyChain, type JournalKind } from './journal.js';
import {
  lineNet,
  receiptTotals,
  refundTotals,
  type RefundedSoFar,
  ReceiptRuleError,
  type PaymentMethod,
  type ReceiptLine,
  type VatLine,
} from './receipt.js';
import { receiptDocument, type StoreInfo } from './receipt-document.js';
import { CATALOG, DB, ENV, PAYMENTS } from './tokens.js';

export interface Register {
  id: string;
  name: string;
  cashDrawer: boolean;
  location: 'shop' | 'storeroom';
  /** A device is paired with the register (spec A2). */
  paired: boolean;
  /** A Stripe Terminal reader is connected (card payments through Stripe). */
  cardReader: boolean;
}

/** A card/TWINT sale as priced when its payment started; booked from it once paid. */
type SaleSnapshot = ReturnType<typeof receiptTotals> & {
  reason?: string;
  receiptDiscount?: Discount;
  location: 'shop' | 'storeroom';
  createdBy: string;
};

interface CardPaymentRow {
  receipt_id: string;
  session_id: string;
  register_id: string;
  reader_id: string | null;
  method: CardMethod;
  amount_rappen: number;
  intent_id: string;
  sale: SaleSnapshot;
  status: 'pending' | 'booked' | 'failed';
  error: string | null;
}

/** Stripe refund of a counter-receipt: pending until Stripe reports it done or failed. */
export type RefundStatus = 'pending' | 'succeeded' | 'failed';

/** A sale as the till sends it, for the receipt and for starting its card payment. */
export interface SaleInput {
  id: string;
  sessionId: string;
  payment: PaymentMethod;
  expectedTotalRappen: number;
  lines: { variantId: string; quantity: number; discount?: Discount }[];
  /** Discount on the whole receipt, after the line discounts. */
  discount?: Discount;
  /** Required with any discount. */
  reason?: string;
  /** Cash: the amount handed over (at least the amount due, at most CHF 1000 more). */
  tenderedRappen?: number;
}

/** Cash handed over beyond the amount due (the till refuses more: a typing error). */
export const MAX_OVERPAY_RAPPEN = 100_000;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export type ReceiptKind = 'sale' | 'storno' | 'return';

export interface Receipt {
  id: string;
  number: string;
  kind: ReceiptKind;
  sessionId: string;
  payment: PaymentMethod;
  totalRappen: number;
  roundingRappen: number;
  payableRappen: number;
  discountRappen: number;
  lines: ReceiptLine[];
  vat: VatLine[];
  /** Counter-receipts: the receipt they refund, and why. Sales with a discount: why. */
  refersTo?: string;
  reason?: string;
  /** Sales: the discount entered on the whole receipt. */
  receiptDiscount?: Discount;
  /** The seller as on the day of the receipt (receipts since migration 0004). */
  store?: StoreInfo;
  /** Card/TWINT through Stripe: the PaymentIntent of the sale. */
  paymentRef?: string;
  /** Card on a Stripe reader: what a card receipt must show (EMV application, AID, …). */
  card?: CardDetails;
  /** Cash sales: the amount handed over (the change is the difference to payable). */
  tenderedRappen?: number;
  /** Counter-receipts of Stripe payments: the state of the refund (not stored on the receipt). */
  refundStatus?: RefundStatus;
  createdBy: string;
  createdAt: string;
}

/** A sale as the return dialog sees it. */
export interface Refundable {
  number: string;
  payment: PaymentMethod;
  createdAt: string;
  lines: {
    variantId: string;
    name: string;
    quantity: number;
    netRappen: number;
    /** Units not returned yet, and what earlier returns paid for this line. */
    left: number;
    refundedRappen: number;
  }[];
  stornoed: boolean;
  /** Everything earlier counter-receipts paid back (positive). */
  refunded: { totalRappen: number; payableRappen: number };
}

/** A receipt of the open session as the till lists it, with what was refunded from it. */
export interface SessionReceipt {
  id: string;
  number: string;
  kind: ReceiptKind;
  payment: PaymentMethod;
  /** Before cash rounding: what a storno must take back. */
  totalRappen: number;
  payableRappen: number;
  createdAt: string;
  /** Sales only: cancelled, or partly returned. */
  stornoed: boolean;
  returned: boolean;
}

/** A receipt found by the till's search (any register, newest first). */
export interface FoundReceipt {
  number: string;
  kind: ReceiptKind;
  payment: PaymentMethod;
  payableRappen: number;
  createdAt: string;
  registerName: string;
}

/** What the drawer of the open session should hold: float plus net cash (spec closing). */
export interface SessionCash {
  openingFloatRappen: number;
  cashRappen: number;
  expectedCashRappen: number;
}

export interface ClosingReport {
  sessionId: string;
  registerId: string;
  openedAt: string;
  closedAt: string;
  /** Sales; counter-receipts are counted in refunds. */
  receipts: number;
  refunds: number;
  /** Net of refunds, per payment method. */
  byPayment: Record<PaymentMethod, number>;
  discountRappen: number;
  vat: VatLine[];
  openingFloatRappen: number;
  expectedCashRappen: number;
  countedCashRappen: number;
  differenceRappen: number;
}

interface SessionRow {
  id: string;
  register_id: string;
  opened_at: Date;
  opening_float: number;
  closed_at: Date | null;
}

/** The single row an INSERT/UPDATE ... RETURNING must produce. */
function one<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('statement returned no row');
  return row;
}

interface ReceiptRow {
  id: string;
  number: string;
  kind: ReceiptKind;
  session_id: string;
  payment: PaymentMethod;
  total: number;
  rounding: number;
  payable: number;
  discount: number;
  lines: ReceiptLine[];
  vat: VatLine[];
  refers_to: string | null;
  reason: string | null;
  receipt_discount: Discount | null;
  store: StoreInfo | null;
  payment_ref: string | null;
  card: CardDetails | null;
  tendered: number | null;
  created_by: string;
  created_at: Date;
}

function receiptOf(r: ReceiptRow): Receipt {
  return {
    id: r.id,
    number: r.number,
    kind: r.kind,
    sessionId: r.session_id,
    payment: r.payment,
    totalRappen: r.total,
    roundingRappen: r.rounding,
    payableRappen: r.payable,
    discountRappen: r.discount,
    lines: r.lines,
    vat: r.vat,
    ...(r.refers_to && { refersTo: r.refers_to }),
    ...(r.reason && { reason: r.reason }),
    ...(r.receipt_discount && { receiptDiscount: r.receipt_discount }),
    ...(r.store && { store: r.store }),
    ...(r.payment_ref && { paymentRef: r.payment_ref }),
    ...(r.card && { card: r.card }),
    ...(r.tendered !== null && r.tendered !== undefined && { tenderedRappen: r.tendered }),
    createdBy: r.created_by,
    createdAt: r.created_at.toISOString(),
  };
}

/** Postgres unique violation. */
const isUniqueViolation = (err: unknown, constraint?: string) => {
  const e = err as { code?: string; constraint?: string };
  return e.code === '23505' && (constraint === undefined || e.constraint === constraint);
};

/** Per variant and receipt; keeps totals far below the integer columns. */
const MAX_LINE_QUANTITY = 1000;
/** A card/TWINT payment no till settled within this time is cancelled in the background. */
const PAYMENT_ABANDONED_MINUTES = 30;
/** Stripe may report a refund failed weeks after it succeeded (up to 30 days): checked this long. */
const REFUND_RECHECK_DAYS = 35;
/** Tries (200 ms apart) for a reader another request is working with. */
const READER_LOCK_ATTEMPTS = 25;
/** Mails of one receipt: enough for a typo and a second address, not for bulk mail. */
const MAX_EMAILS_PER_RECEIPT = 3;

/** Who may see a receipt: the register of this device, or any (store management). */
export interface ReceiptAccess {
  registerId: string;
  anyRegister: boolean;
}

/** CHF 100'000 per receipt. */
const MAX_RECEIPT_RAPPEN = 10_000_000;

/** A retry must repeat the stored sale exactly, otherwise its id was reused. */
export function isSameSale(
  stored: Pick<Receipt, 'sessionId' | 'payment' | 'lines' | 'totalRappen'> &
    Partial<Pick<Receipt, 'kind' | 'reason' | 'receiptDiscount'>>,
  sessionId: string,
  payment: PaymentMethod,
  quantities: ReadonlyMap<string, number>,
  expectedTotalRappen: number,
  discounts: ReadonlyMap<string, Discount> = new Map(),
  reason?: string,
  receiptDiscount?: Discount,
): boolean {
  // The total agreed on the device (before cash rounding), not today's prices: a genuine
  // retry stays valid after a price change, a different sale with the same id does not.
  return (
    (stored.kind ?? 'sale') === 'sale' &&
    (stored.reason ?? undefined) === (reason || undefined) &&
    sameDiscount(stored.receiptDiscount, receiptDiscount) &&
    stored.lines.every((l) => sameDiscount(l.discount, discounts.get(l.variantId))) &&
    stored.sessionId === sessionId &&
    stored.payment === payment &&
    stored.totalRappen === expectedTotalRappen &&
    stored.lines.length === quantities.size &&
    stored.lines.every((l) => quantities.get(l.variantId) === l.quantity)
  );
}

function sameDiscount(a?: Discount, b?: Discount): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** A refund retry must repeat the stored counter-receipt, otherwise its id was reused. */
export function isSameRefund(
  stored: Pick<
    Receipt,
    'kind' | 'sessionId' | 'lines' | 'totalRappen' | 'payableRappen' | 'refersTo' | 'reason'
  >,
  input: {
    kind: 'storno' | 'return';
    sessionId: string;
    lines?: readonly { variantId: string; quantity: number }[];
    reason: string;
    expectedTotalRappen: number;
    expectedPayableRappen?: number;
  },
  originalId: string | undefined,
): boolean {
  const same =
    (input.expectedPayableRappen === undefined ||
      -stored.payableRappen === input.expectedPayableRappen) &&
    stored.kind === input.kind &&
    stored.sessionId === input.sessionId &&
    stored.refersTo === originalId &&
    stored.reason === input.reason.trim() &&
    -stored.totalRappen === input.expectedTotalRappen;
  if (!same || input.kind === 'storno') return same;
  const wanted = quantitiesOf(input.lines ?? []);
  return (
    stored.lines.length === wanted.size &&
    stored.lines.every((l) => wanted.get(l.variantId) === l.quantity)
  );
}

/** Units and discounts per article of a sale, with the rules for discounts. */
function saleShape(input: Pick<SaleInput, 'lines' | 'discount' | 'reason'>) {
  const quantities = quantitiesOf(input.lines);
  const discounts = new Map<string, Discount>();
  for (const l of input.lines) {
    if (l.discount) discounts.set(l.variantId, l.discount);
  }
  // Same article on two lines: one discount could not tell which units it is for.
  if (discounts.size > 0 && quantities.size !== input.lines.length) {
    throw new UnprocessableEntityException('a discounted article can only be on one line');
  }
  const discounted = discounts.size > 0 || input.discount !== undefined;
  if (discounted && !input.reason?.trim()) {
    throw new UnprocessableEntityException('a discount needs a reason');
  }
  return { quantities, discounts, discounted };
}

/** Stripe refused a request: its message for invalid requests, otherwise a gateway error. */
function stripeFailure(err: unknown, what: string): Error {
  if (err instanceof Stripe.errors.StripeInvalidRequestError) {
    return new UnprocessableEntityException(`${what}: ${err.message}`);
  }
  if (err instanceof Stripe.errors.StripeCardError) {
    return new UnprocessableEntityException(`${what}: ${err.message}`);
  }
  return new BadGatewayException(`${what}: payment provider not reachable`);
}

function quantitiesOf(lines: readonly { variantId: string; quantity: number }[]) {
  const sum = new Map<string, number>();
  for (const l of lines) sum.set(l.variantId, (sum.get(l.variantId) ?? 0) + l.quantity);
  return sum;
}

/** Event lines of a receipt: the paid amount per line, so stock values use real prices. */
function eventLines(lines: readonly ReceiptLine[]) {
  return lines.map((l) => ({
    sku: l.sku,
    variantId: l.variantId,
    quantity: l.quantity,
    unitPriceRappen: Math.round(lineNet(l) / l.quantity),
    lineTotalRappen: lineNet(l),
    name: truncate(l.name, 200),
  }));
}

@Injectable()
export class PosService {
  private readonly log = new Logger('Pos');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV)
    private readonly env: Pick<
      Env,
      | 'DB_SCHEMA'
      | 'POS_DISCOUNT_LIMIT_PERCENT'
      | 'STORE_LEGAL_NAME'
      | 'STORE_ADDRESS'
      | 'STORE_UID'
      | 'STORE_PHONE'
      | 'STORE_EMAIL'
      | 'STRIPE_TERMINAL_LOCATION'
      | 'POS_PUBLIC_URL'
    >,
    @Inject(CATALOG) private readonly catalog: Catalog,
    @Inject(PAYMENTS) private readonly payments: CardPayments,
  ) {}

  async registers(): Promise<Register[]> {
    return this.db.transaction((tx) => this.registerRows(tx, '', []));
  }

  private async registerRows(tx: Sql, where: string, params: unknown[]): Promise<Register[]> {
    const rows = await tx.query<{
      id: string;
      name: string;
      cash_drawer: boolean;
      location: Register['location'];
      paired_at: Date | null;
      stripe_reader_id: string | null;
    }>(
      `SELECT "id", "name", "cash_drawer", "location", "paired_at", "stripe_reader_id"
         FROM "register" ${where} ORDER BY "name"`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cashDrawer: r.cash_drawer,
      location: r.location,
      paired: r.paired_at !== null,
      cardReader: r.stripe_reader_id !== null,
    }));
  }

  async createRegister(input: Omit<Register, 'id' | 'paired' | 'cardReader'>): Promise<Register> {
    const register = { id: randomUUID(), ...input, paired: false, cardReader: false };
    try {
      await this.db.transaction((tx) =>
        tx.query(
          `INSERT INTO "register" ("id", "name", "cash_drawer", "location") VALUES ($1, $2, $3, $4)`,
          [register.id, register.name, register.cashDrawer, register.location],
        ),
      );
    } catch (err) {
      if (isUniqueViolation(err, 'register_one_cash_drawer')) {
        throw new ConflictException('there is already a central register');
      }
      if (isUniqueViolation(err)) throw new ConflictException('register name already exists');
      throw err;
    }
    return register;
  }

  /**
   * A one-time code to pair a device with the register (spec A2), valid 15 minutes. A new
   * code replaces an older one; pairing replaces the device paired before.
   */
  async createPairing(
    registerId: string,
    staffId: string,
  ): Promise<{ code: string; expiresAt: string }> {
    const code = Array.from({ length: PAIRING_CODE_LENGTH }, () =>
      PAIRING_ALPHABET.charAt(randomInt(PAIRING_ALPHABET.length)),
    ).join('');
    return this.db.transaction(async (tx) => {
      await this.register(tx, registerId);
      await tx.query(`DELETE FROM "register_pairing" WHERE "register_id" = $1`, [registerId]);
      const [row] = await tx.query<{ expires_at: Date }>(
        `INSERT INTO "register_pairing" ("code_hash", "register_id", "expires_at", "created_by")
         VALUES ($1, $2, now() + interval '15 minutes', $3) RETURNING "expires_at"`,
        [sha256(code), registerId, staffId],
      );
      return { code, expiresAt: row!.expires_at.toISOString() };
    });
  }

  /** Redeems a pairing code; returns the register and the device token (only its hash is kept). */
  async pairDevice(code: string, staffId: string): Promise<{ register: Register; token: string }> {
    const token = randomBytes(32).toString('base64url');
    return this.db.transaction(async (tx) => {
      const [pairing] = await tx.query<{ register_id: string }>(
        `DELETE FROM "register_pairing" WHERE "code_hash" = $1 AND "expires_at" > now()
         RETURNING "register_id"`,
        // A pasted note works too; without a code in it, the input as typed (it matches none).
        [sha256(extractPairingCode(code) ?? normalisePairingCode(code))],
      );
      if (!pairing) throw new UnprocessableEntityException('pairing code invalid or expired');
      await tx.query(
        `UPDATE "register" SET "device_token_hash" = $2, "paired_at" = now() WHERE "id" = $1`,
        [pairing.register_id, sha256(token)],
      );
      await this.journal(tx, 'device-paired', { registerId: pairing.register_id, staffId });
      const [register] = await this.registerRows(tx, `WHERE "id" = $1`, [pairing.register_id]);
      return { register: register!, token };
    });
  }

  /**
   * Releases the device from its register (store management): the register has no device
   * until one is paired again. Refused while the register has an open session.
   */
  async unpairDevice(registerId: string, token: string, staffId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // The register row is the lock against a session opened (or a device paired) meanwhile.
      const [paired] = await tx.query(
        `SELECT 1 FROM "register" WHERE "id" = $1 AND "device_token_hash" = $2 FOR UPDATE`,
        [registerId, sha256(token)],
      );
      if (!paired) throw new ConflictException('this device is not paired with the register');
      const [open] = await tx.query(
        `SELECT 1 FROM "cash_session" WHERE "register_id" = $1 AND "closed_at" IS NULL`,
        [registerId],
      );
      if (open) throw new ConflictException('close the register first');
      await tx.query(
        `UPDATE "register" SET "device_token_hash" = NULL, "paired_at" = NULL WHERE "id" = $1`,
        [registerId],
      );
      await this.journal(tx, 'device-unpaired', { registerId, staffId });
    });
  }

  /** The register this device is paired with (device token from its cookie), or null. */
  async deviceRegister(token: string | undefined): Promise<Register | null> {
    if (!token) return null;
    return this.db.transaction(async (tx) => {
      const [register] = await this.registerRows(tx, `WHERE "device_token_hash" = $1`, [
        sha256(token),
      ]);
      return register ?? null;
    });
  }

  /** Sessions and receipts of a register only from the device paired with it (spec A2). */
  private async assertSessionOnDevice(tx: Sql, sessionId: string, deviceRegisterId: string) {
    const [row] = await tx.query<{ register_id: string }>(
      `SELECT "register_id" FROM "cash_session" WHERE "id" = $1`,
      [sessionId],
    );
    if (!row) throw new NotFoundException('session not found');
    if (row.register_id !== deviceRegisterId) {
      throw new ForbiddenException('this device is not paired with the register');
    }
  }

  /** Opens a session; only a register with a cash drawer has an opening float. */
  async openSession(
    registerId: string,
    openingFloatRappen: number,
    staffId: string,
    deviceRegisterId: string,
  ): Promise<{ id: string }> {
    if (registerId !== deviceRegisterId) {
      throw new ForbiddenException('this device is not paired with the register');
    }
    return this.db.transaction(async (tx) => {
      // Same lock as unpairDevice: unpairing waits for this session, or this waits for it.
      await tx.query(`SELECT 1 FROM "register" WHERE "id" = $1 FOR UPDATE`, [registerId]);
      const register = await this.register(tx, registerId);
      if (!register.cashDrawer && openingFloatRappen !== 0) {
        throw new UnprocessableEntityException('only the central register has a cash float');
      }
      const id = randomUUID();
      try {
        await tx.query(
          `INSERT INTO "cash_session" ("id", "register_id", "opened_by", "opening_float")
           VALUES ($1, $2, $3, $4)`,
          [id, registerId, staffId, openingFloatRappen],
        );
      } catch (err) {
        if (isUniqueViolation(err))
          throw new ConflictException('register already has an open session');
        throw err;
      }
      await this.journal(tx, 'session-opened', {
        sessionId: id,
        registerId,
        openingFloatRappen,
        staffId,
      });
      return { id };
    });
  }

  /** The open session of the device's register. */
  async currentSession(registerId: string): Promise<{ id: string; openedAt: string } | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<SessionRow>(
        `SELECT "id", "opened_at" FROM "cash_session" WHERE "register_id" = $1 AND "closed_at" IS NULL`,
        [registerId],
      );
      return row ? { id: row.id, openedAt: row.opened_at.toISOString() } : null;
    });
  }

  /**
   * Creates a receipt. Prices, names and VAT come from the commerce core; the device
   * only sends variant ids and quantities. The receipt id is generated by the device:
   * a retried request returns the stored receipt instead of selling twice, but only if
   * it is the same sale (session, payment and quantities); anything else is a conflict.
   * The sale fails if the total differs from the one shown at the till (price change).
   */
  async createReceipt(
    input: SaleInput,
    staffId: string,
    credentials: Record<string, string>,
    deviceRegisterId: string,
    /** Store management may give any discount; others up to POS_DISCOUNT_LIMIT_PERCENT. */
    unlimitedDiscount = false,
  ): Promise<Receipt> {
    await this.db.transaction((tx) =>
      this.assertSessionOnDevice(tx, input.sessionId, deviceRegisterId),
    );
    const { quantities, discounts, discounted } = saleShape(input);
    const replay = (stored: Receipt): Receipt => {
      if (
        !isSameSale(
          stored,
          input.sessionId,
          input.payment,
          quantities,
          input.expectedTotalRappen,
          discounts,
          // Stored only with a discount: a reason without one is not part of the sale.
          discounted ? input.reason?.trim() : undefined,
          input.discount,
        )
      ) {
        throw new ConflictException('receipt id already used');
      }
      return stored;
    };
    const existing = await this.receiptById(input.id);
    if (existing) {
      return replay(existing);
    }
    // With Stripe a card/TWINT receipt is booked by its payment (paymentState), and a
    // receipt id that started a payment is never booked another way.
    if (this.payments.enabled) {
      const payment = await this.cardPayment(input.id);
      if (payment) {
        throw payment.status === 'pending'
          ? new ConflictException('payment is still running')
          : new ConflictException('receipt id already used');
      }
      if (input.payment !== 'cash') {
        throw new UnprocessableEntityException('card payments run through the payment provider');
      }
    }

    try {
      const lines = await this.saleLines(quantities, discounts, credentials);
      return await this.db.transaction(async (tx) => {
        await this.claimReceiptId(tx, input.id);
        const { session, totals } = await this.priceSale(tx, input, lines, unlimitedDiscount);
        const { lines: booked, ...amounts } = totals;
        const tendered = input.tenderedRappen;
        if (tendered !== undefined) {
          if (input.payment !== 'cash') {
            throw new UnprocessableEntityException('only cash is handed over');
          }
          if (tendered < amounts.payableRappen) {
            throw new UnprocessableEntityException('cash handed over is less than the amount due');
          }
          if (tendered - amounts.payableRappen > MAX_OVERPAY_RAPPEN) {
            throw new UnprocessableEntityException('cash handed over is too much');
          }
        }
        const receipt = await this.insertReceipt(tx, {
          id: input.id,
          kind: 'sale',
          sessionId: input.sessionId,
          payment: input.payment,
          ...amounts,
          lines: booked,
          ...(discounted && { reason: input.reason!.trim() }),
          ...(input.discount && { receiptDiscount: input.discount }),
          ...(tendered !== undefined && { tenderedRappen: tendered }),
          createdBy: staffId,
        });
        await enqueue(
          tx,
          createEvent('pos.receipt.completed', 'pos', {
            receiptNumber: receipt.number,
            sessionId: input.sessionId,
            location: session.location as 'shop' | 'storeroom',
            lines: eventLines(booked),
            totalRappen: amounts.payableRappen,
            payment: input.payment,
          }),
          this.env.DB_SCHEMA,
        );
        return receipt;
      });
    } catch (err) {
      // Two concurrent retries of the same receipt: whatever stopped the second one (the
      // unique id, or prices or the catalogue changed meanwhile), it returns the first.
      const stored = await this.receiptById(input.id);
      if (stored) return replay(stored);
      throw err;
    }
  }

  /** Current prices of the sale's articles (staff credentials: the catalogue as admin). */
  private async saleLines(
    quantities: Map<string, number>,
    discounts: Map<string, Discount>,
    credentials: Record<string, string>,
  ) {
    if ([...quantities.values()].some((q) => q > MAX_LINE_QUANTITY)) {
      throw new UnprocessableEntityException('quantity too high');
    }
    const variants = await this.catalog.variants([...quantities.keys()], credentials);
    return [...quantities].map(([variantId, quantity]) => {
      const v = variants.get(variantId);
      if (!v) throw new UnprocessableEntityException(`unknown variant ${variantId}`);
      const discount = discounts.get(variantId);
      return { ...v, quantity, ...(discount && { discount }) };
    });
  }

  /**
   * Totals of a sale in its open session, with every rule a receipt must meet (discount
   * limit, maximum, the total the till showed); the same for the receipt and its payment.
   */
  private async priceSale(
    tx: Sql,
    input: SaleInput,
    lines: Awaited<ReturnType<PosService['saleLines']>>,
    unlimitedDiscount: boolean,
  ) {
    const [session] = await tx.query<SessionRow & { cash_drawer: boolean; location: string }>(
      `SELECT s."id", s."closed_at", r."cash_drawer", r."location"
             FROM "cash_session" s JOIN "register" r ON r."id" = s."register_id"
            WHERE s."id" = $1 FOR SHARE OF s`,
      [input.sessionId],
    );
    if (!session) throw new NotFoundException('session not found');
    if (session.closed_at) throw new ConflictException('session is closed');

    let totals;
    try {
      totals = receiptTotals(
        lines,
        input.payment,
        { cashDrawer: session.cash_drawer },
        input.discount,
      );
    } catch (err) {
      if (err instanceof ReceiptRuleError) throw new UnprocessableEntityException(err.message);
      throw err;
    }
    const limitBp = Math.round(this.env.POS_DISCOUNT_LIMIT_PERCENT * 100);
    if (
      !unlimitedDiscount &&
      totals.discountRappen > 0 &&
      exceedsDiscountLimit(
        {
          lines: totals.lines.map((l) => ({
            grossRappen: l.unitPriceRappen * l.quantity,
            lineDiscountRappen: l.lineDiscountRappen ?? 0,
            receiptDiscountRappen: l.receiptDiscountRappen ?? 0,
            netRappen: lineNet(l),
          })),
          grossRappen: totals.totalRappen + totals.discountRappen,
          discountRappen: totals.discountRappen,
          totalRappen: totals.totalRappen,
        },
        limitBp,
      )
    ) {
      throw new UnprocessableEntityException('discount above the limit needs store management');
    }
    if (totals.totalRappen + totals.discountRappen > MAX_RECEIPT_RAPPEN) {
      throw new UnprocessableEntityException('receipt total too high');
    }
    if (totals.totalRappen !== input.expectedTotalRappen) {
      throw new ConflictException('prices have changed');
    }
    return { session, totals };
  }

  /**
   * Closing a session settles its running card/TWINT payments: paid ones are booked, the
   * others cancelled (also those of a lost device). Without Stripe they cannot be checked.
   */
  private async settleRunningPayments(sessionId: string, deviceRegisterId: string) {
    if (!this.payments.enabled) return;
    const running = await this.db.transaction((tx) =>
      tx.query<{ receipt_id: string }>(
        `SELECT "receipt_id" FROM "card_payment"
          WHERE "session_id" = $1 AND "register_id" = $2 AND "status" = 'pending'`,
        [sessionId, deviceRegisterId],
      ),
    );
    for (const { receipt_id: id } of running) {
      const state = await this.paymentState(id, deviceRegisterId);
      if (state.status === 'pending') await this.cancelPayment(id, deviceRegisterId);
    }
    // Refunds reserved but not sent (e.g. the device was lost before the answer).
    const refunds = await this.db.transaction((tx) =>
      tx.query<{ receipt_id: string }>(
        `SELECT f."receipt_id" FROM "card_refund" f
           JOIN "receipt" r ON r."id" = f."receipt_id"
           JOIN "cash_session" s ON s."id" = r."session_id"
          WHERE r."session_id" = $1 AND s."register_id" = $2
            AND f."status" = 'pending' AND f."stripe_refund_id" IS NULL`,
        [sessionId, deviceRegisterId],
      ),
    );
    for (const { receipt_id: id } of refunds) await this.settleRefund(id);
  }

  /**
   * Background settling (every replica runs it, one at a time): payments no till asks
   * about any more are booked or, after PAYMENT_ABANDONED_MINUTES, cancelled; refunds are
   * sent or asked about; refunds that succeeded are checked again for some days, as Stripe
   * may still report them failed. Every step is idempotent; failures wait for the next run.
   */
  async sweepPayments(now = new Date()): Promise<void> {
    if (!this.payments.enabled) return;
    await this.db.transaction(async (lock) => {
      const [lockRow] = await lock.query<{ got: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtext('zero7-pos-sweep')) AS "got"`,
      );
      if (!lockRow?.got) return;
      const payments = await this.db.transaction((tx) =>
        tx.query<{ receipt_id: string; register_id: string; old: boolean }>(
          `SELECT "receipt_id", "register_id",
                  "created_at" < $1::timestamptz - make_interval(mins => $2) AS "old"
             FROM "card_payment"
            WHERE "status" = 'pending' AND "created_at" < $1::timestamptz - interval '2 minutes'
            ORDER BY "created_at" LIMIT 100`,
          [now.toISOString(), PAYMENT_ABANDONED_MINUTES],
        ),
      );
      for (const p of payments) {
        await this.quietly(`payment ${p.receipt_id}`, async () => {
          const state = await this.paymentState(p.receipt_id, p.register_id);
          if (state.status === 'pending' && p.old) {
            await this.cancelPayment(p.receipt_id, p.register_id);
          }
        });
      }
      const refunds = await this.db.transaction((tx) =>
        tx.query<{
          receipt_id: string;
          intent_id: string;
          amount_rappen: number;
          stripe_refund_id: string | null;
          status: RefundStatus;
        }>(
          `SELECT "receipt_id", "intent_id", "amount_rappen", "stripe_refund_id", "status"
             FROM "card_refund"
            WHERE ("status" = 'pending' AND "updated_at" < $1::timestamptz - interval '1 minute')
               OR ("status" = 'succeeded' AND "stripe_refund_id" IS NOT NULL
                   AND "succeeded_at" > $1::timestamptz - make_interval(days => $2)
                   AND ("checked_at" IS NULL OR "checked_at" < $1::timestamptz - interval '6 hours'))
            ORDER BY "updated_at" LIMIT 100`,
          [now.toISOString(), REFUND_RECHECK_DAYS],
        ),
      );
      for (const r of refunds) {
        await this.quietly(`refund ${r.receipt_id}`, async () => {
          try {
            await this.sendRefund(r.receipt_id, r);
          } catch (err) {
            // To the back of the queue: others are not held up by this one.
            await this.db.transaction((tx) =>
              tx.query(
                `UPDATE "card_refund" SET "updated_at" = now(), "checked_at" = now()
                  WHERE "receipt_id" = $1`,
                [r.receipt_id],
              ),
            );
            throw err;
          }
        });
      }
    });
  }

  private async quietly(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (err) {
      this.log.warn(`settling ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Card and TWINT through Stripe, and in test mode with a simulated reader. */
  paymentSettings(): { cardPayments: 'stripe' | 'external'; testMode: boolean } {
    return {
      cardPayments: this.payments.enabled ? 'stripe' : 'external',
      testMode: this.payments.enabled && this.payments.testMode,
    };
  }

  /**
   * Starts the card (reader) or TWINT (QR code) payment of a sale. The sale is priced and
   * stored now; once Stripe reports the payment, the pos service books the receipt from
   * this snapshot (paymentState), so a price change or a lost answer cannot lose a paid
   * sale. The device's receipt id makes it idempotent: sending again returns the payment.
   */
  async startPayment(
    input: SaleInput,
    staffId: string,
    credentials: Record<string, string>,
    deviceRegisterId: string,
    unlimitedDiscount = false,
  ): Promise<PaymentState> {
    // One start per receipt id at a time (all replicas): a retry while the first request
    // still prices and creates the intent waits for it and then finds its payment, instead
    // of pricing again (and failing on a price change while the first one charges).
    return this.db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `zero7-pos-start:${input.id.toLowerCase()}`,
      ]);
      return this.startPaymentLocked(
        input,
        staffId,
        credentials,
        deviceRegisterId,
        unlimitedDiscount,
      );
    });
  }

  private async startPaymentLocked(
    input: SaleInput,
    staffId: string,
    credentials: Record<string, string>,
    deviceRegisterId: string,
    unlimitedDiscount: boolean,
  ): Promise<PaymentState> {
    if (!this.payments.enabled) {
      throw new UnprocessableEntityException('card payments are not configured');
    }
    const method = input.payment;
    if (method === 'cash') throw new UnprocessableEntityException('cash needs no payment');
    await this.db.transaction((tx) =>
      this.assertSessionOnDevice(tx, input.sessionId, deviceRegisterId),
    );
    const { quantities, discounts, discounted } = saleShape(input);
    const reason = discounted ? input.reason?.trim() : undefined;
    const known = await this.cardPayment(input.id);
    if (known) {
      if (
        known.register_id !== deviceRegisterId ||
        !isSameSale(
          { ...known.sale, sessionId: known.session_id, payment: known.method },
          input.sessionId,
          method,
          quantities,
          input.expectedTotalRappen,
          discounts,
          reason,
          input.discount,
        )
      ) {
        throw new ConflictException('receipt id already used');
      }
      return this.paymentState(input.id, deviceRegisterId);
    }
    const existing = await this.receiptById(input.id);
    if (existing) {
      // A fully discounted sale is booked without a payment: its retry gets the receipt.
      if (
        existing.payableRappen === 0 &&
        !existing.paymentRef &&
        isSameSale(
          existing,
          input.sessionId,
          method,
          quantities,
          input.expectedTotalRappen,
          discounts,
          reason,
          input.discount,
        )
      ) {
        return {
          receiptId: input.id,
          method,
          amountRappen: 0,
          status: 'succeeded',
          ...(await this.booked(input.id)),
        };
      }
      throw new ConflictException('receipt id already used');
    }

    const lines = await this.saleLines(quantities, discounts, credentials);
    const { sale, register } = await this.db.transaction(async (tx) => {
      const { session, totals } = await this.priceSale(tx, input, lines, unlimitedDiscount);
      const [reg] = await tx.query<{ name: string; stripe_reader_id: string | null }>(
        `SELECT "name", "stripe_reader_id" FROM "register" WHERE "id" = $1`,
        [deviceRegisterId],
      );
      const snapshot: SaleSnapshot = {
        ...totals,
        ...(reason && { reason }),
        ...(input.discount && { receiptDiscount: input.discount }),
        location: session.location as SaleSnapshot['location'],
        createdBy: staffId,
      };
      // The receipt is booked after the money is taken: what could stop it is checked now.
      try {
        createEvent('pos.receipt.completed', 'pos', {
          receiptNumber: '2000-000001',
          sessionId: input.sessionId,
          location: snapshot.location,
          lines: eventLines(totals.lines),
          totalRappen: totals.payableRappen,
          payment: method,
        });
      } catch {
        throw new UnprocessableEntityException('sale cannot be booked');
      }
      return { sale: snapshot, register: reg };
    });
    const amount = sale.payableRappen;
    // Nothing to pay (fully discounted): booked at once, no payment at Stripe.
    if (amount === 0) {
      const raced = await this.db.transaction(async (tx) => {
        await this.claimReceiptId(tx, input.id);
        // A concurrent retry booked it meanwhile: compared on the known path.
        const [booked] = await tx.query(`SELECT 1 FROM "receipt" WHERE "id" = $1`, [input.id]);
        if (booked) return true;
        const [open] = await tx.query(
          `SELECT 1 FROM "cash_session" WHERE "id" = $1 AND "closed_at" IS NULL FOR SHARE`,
          [input.sessionId],
        );
        if (!open) throw new ConflictException('session is closed');
        await this.bookSnapshot(tx, input.id, input.sessionId, method, sale);
        return false;
      });
      if (raced) {
        return this.startPaymentLocked(
          input,
          staffId,
          credentials,
          deviceRegisterId,
          unlimitedDiscount,
        );
      }
      return {
        receiptId: input.id,
        method,
        amountRappen: 0,
        status: 'succeeded',
        ...(await this.booked(input.id)),
      };
    }
    const readerId = register?.stripe_reader_id ?? null;
    if (method === 'card' && !readerId) {
      throw new UnprocessableEntityException('no card reader at this register');
    }
    if (method === 'twint' && !this.env.POS_PUBLIC_URL) {
      throw new UnprocessableEntityException('TWINT needs POS_PUBLIC_URL');
    }

    const stripe = this.payments.stripe();
    let intent: Stripe.PaymentIntent;
    try {
      intent = await stripe.paymentIntents.create(
        {
          amount,
          currency: 'chf',
          capture_method: 'automatic',
          description: `zero-7 ${register?.name ?? 'till'}`,
          metadata: {
            zero7ReceiptId: input.id,
            zero7SessionId: input.sessionId,
            zero7RegisterId: deviceRegisterId,
          },
          ...(method === 'card'
            ? { allowed_payment_method_types: ['card_present'] }
            : {
                allowed_payment_method_types: ['twint'],
                payment_method_data: { type: 'twint' },
                confirm: true,
                // Own page: drops the client secret Stripe appends from the address bar.
                return_url: `${this.env.POS_PUBLIC_URL}/paid.html`,
              }),
        },
        // One intent per receipt id: a retry after a lost answer gets the same one.
        { idempotencyKey: `zero7-pos-sale:${input.id}` },
      );
    } catch (err) {
      if (err instanceof Stripe.errors.StripeIdempotencyError) {
        throw new ConflictException('receipt id already used');
      }
      throw stripeFailure(err, 'payment not started');
    }
    // Under the session lock: a session closed meanwhile takes no payment (closing waits
    // for running payments, see closeSession).
    const inserted = await this.db.transaction(async (tx) => {
      const free = await this.claimReceiptId(tx, input.id, true);
      // A concurrent start with this id won (same intent, same key): never cancel it here.
      const [winner] = await tx.query(`SELECT 1 FROM "card_payment" WHERE "receipt_id" = $1`, [
        input.id,
      ]);
      if (winner) return [];
      const [open] = await tx.query(
        `SELECT 1 FROM "cash_session" WHERE "id" = $1 AND "closed_at" IS NULL FOR SHARE`,
        [input.sessionId],
      );
      if (!open || !free) {
        // Session closed meanwhile, or a cash sale or refund took the id: the intent is
        // this request's alone.
        await this.cancelIntent(intent.id);
        throw new ConflictException(!open ? 'session is closed' : 'receipt id already used');
      }
      return tx.query(
        `INSERT INTO "card_payment" ("receipt_id", "session_id", "register_id", "reader_id",
           "method", "amount_rappen", "intent_id", "sale")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING 1`,
        [
          input.id,
          input.sessionId,
          deviceRegisterId,
          readerId,
          method,
          amount,
          intent.id,
          JSON.stringify(sale),
        ],
      );
    });
    if (inserted.length === 0) {
      // A concurrent start with the same id won: compare it with this sale (known path).
      return this.startPaymentLocked(
        input,
        staffId,
        credentials,
        deviceRegisterId,
        unlimitedDiscount,
      );
    }
    if (method === 'card') {
      try {
        await this.dispatch(readerId!, intent.id, input.id, true);
      } catch (err) {
        // The reader refused (offline, busy): this attempt is over, the till may start again.
        // If the intent cannot be cancelled the payment stays open (state, send again).
        if (await this.cancelIntent(intent.id)) {
          await this.closePayment(input.id, 'reader');
          throw err;
        }
      }
    }
    return this.paymentState(input.id, deviceRegisterId);
  }

  /**
   * One receipt id, one use: a sale, a card payment or a counter-receipt, serialized per id
   * (transaction lock). For a payment: false when a receipt has the id. Otherwise refused
   * when a card payment has it.
   */
  private async claimReceiptId(tx: Sql, id: string, forPayment = false): Promise<boolean> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`zero7-pos-receipt:${id}`]);
    if (forPayment) {
      const [receipt] = await tx.query(`SELECT 1 FROM "receipt" WHERE "id" = $1`, [id]);
      return !receipt;
    }
    const [payment] = await tx.query<{ status: string }>(
      `SELECT "status" FROM "card_payment" WHERE "receipt_id" = $1`,
      [id],
    );
    if (payment) {
      throw new ConflictException(
        payment.status === 'pending' ? 'payment is still running' : 'receipt id already used',
      );
    }
    return true;
  }

  /**
   * Sends the intent to the reader. A reader that refused (offline, busy) leaves the
   * payment for another try; a timeout may still have reached it (the state shows it).
   */
  private async dispatch(readerId: string, intentId: string, receiptId: string, first: boolean) {
    await this.withReader(readerId, async () => {
      try {
        await this.payments.stripe().terminal.readers.processPaymentIntent(
          readerId,
          { payment_intent: intentId, process_config: { skip_tipping: true } },
          // The first dispatch once per receipt; "send again" is a new attempt on purpose.
          first ? { idempotencyKey: `zero7-pos-reader:${receiptId}` } : undefined,
        );
      } catch (err) {
        if (readerRefused(err)) throw stripeFailure(err, 'card reader');
        // Timeout or connection error: the reader may have it; the state tells.
      }
    });
  }

  /**
   * Reader actions one at a time across all pos replicas (transaction lock in the shared
   * database): checking whose action the reader runs and acting on it cannot interleave
   * with the next payment's start.
   */
  private async withReader<T>(readerId: string, work: () => Promise<T>): Promise<T> {
    // Tried, not waited for: a waiting request would hold a pooled connection meanwhile.
    for (let attempt = 0; attempt < READER_LOCK_ATTEMPTS; attempt++) {
      const done = await this.db.transaction(async (tx) => {
        const [lock] = await tx.query<{ got: boolean }>(
          `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS "got"`,
          [`zero7-pos-reader:${readerId}`],
        );
        return lock?.got ? { value: await work() } : null;
      });
      if (done) return done.value;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new ConflictException('card reader is busy');
  }

  /** Whether the reader runs this payment's action now. */
  private async readerBusyWith(readerId: string, intentId: string): Promise<boolean> {
    const reader = await this.payments
      .stripe()
      .terminal.readers.retrieve(readerId)
      .catch(() => null);
    return (
      !!reader &&
      !('deleted' in reader && reader.deleted) &&
      readerWork(reader as Stripe.Terminal.Reader, intentId).state === 'busy'
    );
  }

  /**
   * The payment of a sale as Stripe reports it now (the till polls while it runs). A
   * succeeded payment is booked here, once, from the stored sale; a declined or cancelled
   * one is closed. Only the register that started it sees it.
   */
  async paymentState(receiptId: string, deviceRegisterId: string): Promise<PaymentState> {
    const row = await this.cardPayment(receiptId);
    if (!row || row.register_id !== deviceRegisterId) {
      throw new NotFoundException('payment not found');
    }
    const base = { receiptId, method: row.method, amountRappen: row.amount_rappen };
    if (row.status === 'booked')
      return { ...base, status: 'succeeded', ...(await this.booked(receiptId)) };
    if (row.status === 'failed') return { ...base, status: 'failed', error: row.error ?? 'failed' };

    const stripe = this.payments.stripe();
    let intent: Stripe.PaymentIntent;
    try {
      intent = await stripe.paymentIntents.retrieve(row.intent_id, { expand: ['latest_charge'] });
    } catch (err) {
      // A failed look says nothing about the payment: never a reason to give the sale up.
      this.log.warn(
        `payment state ${receiptId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException('payment state: payment provider not reachable');
    }
    if (intent.status === 'succeeded') {
      const wrong = verifyIntent(intent, receiptId, row.amount_rappen);
      if (wrong) {
        // Paid, but not as started (changed in the Stripe dashboard): no receipt; the money
        // must be sorted out in Stripe.
        this.log.error(`payment ${receiptId} (${intent.id}) succeeded but ${wrong}`);
        await this.closePayment(receiptId, wrong);
        return { ...base, status: 'failed', error: wrong };
      }
      // Success only when the receipt is booked (another request may have closed it).
      return (await this.bookPaid(receiptId, intent))
        ? { ...base, status: 'succeeded', ...(await this.booked(receiptId)) }
        : this.paymentState(receiptId, deviceRegisterId);
    }
    if (intent.status === 'canceled') {
      await this.closePayment(receiptId, 'canceled');
      return { ...base, status: 'failed', error: 'canceled' };
    }
    let failure = declineOf(intent);
    let readerIdle = false;
    if (row.method === 'card' && row.reader_id && !failure) {
      const reader = await stripe.terminal.readers.retrieve(row.reader_id).catch(() => null);
      if (reader && !('deleted' in reader && reader.deleted)) {
        const work = readerWork(reader as Stripe.Terminal.Reader, intent.id);
        if (work.state === 'failed') failure = work.message;
        readerIdle = work.state === 'idle' && intent.status === 'requires_payment_method';
      }
    }
    if (failure) {
      // This attempt is over: the intent is cancelled so it cannot be paid later. If that
      // fails (paid meanwhile, Stripe unreachable) the next poll looks again.
      if (await this.cancelIntent(intent.id)) {
        await this.closePayment(receiptId, failure);
        return { ...base, status: 'failed', error: failure };
      }
      return stateOf(receiptId, row.method, intent);
    }
    return { ...stateOf(receiptId, row.method, intent), ...(readerIdle && { readerIdle }) };
  }

  /** Card: sends the payment to the reader again (it was not working on it). */
  async retryReader(receiptId: string, deviceRegisterId: string): Promise<PaymentState> {
    const row = await this.cardPayment(receiptId);
    if (!row || row.register_id !== deviceRegisterId || row.method !== 'card' || !row.reader_id) {
      throw new NotFoundException('payment not found');
    }
    const state = await this.paymentState(receiptId, deviceRegisterId);
    if (state.status !== 'pending' || !state.readerIdle) return state;
    await this.dispatch(row.reader_id, row.intent_id, receiptId, false);
    return this.paymentState(receiptId, deviceRegisterId);
  }

  /** Stops a running payment (customer changed their mind, reader stuck). */
  async cancelPayment(receiptId: string, deviceRegisterId: string): Promise<PaymentState> {
    const row = await this.cardPayment(receiptId);
    if (!row || row.register_id !== deviceRegisterId) {
      throw new NotFoundException('payment not found');
    }
    if (row.status !== 'pending') return this.paymentState(receiptId, deviceRegisterId);
    const readerId = row.method === 'card' ? row.reader_id : null;
    if (readerId) {
      // Only the reader's action for this payment, never the next customer's.
      await this.withReader(readerId, async () => {
        if (await this.readerBusyWith(readerId, row.intent_id)) {
          await this.payments
            .stripe()
            .terminal.readers.cancelAction(readerId)
            .catch(() => undefined);
        }
      });
    }
    // Paid meanwhile: cancelling fails and the state books the receipt instead.
    if (await this.cancelIntent(row.intent_id)) await this.closePayment(receiptId, 'canceled');
    return this.paymentState(receiptId, deviceRegisterId);
  }

  /** Test mode: the simulated reader gets a test card (approved or declined). */
  async simulateCard(
    receiptId: string,
    deviceRegisterId: string,
    outcome: 'approve' | 'decline',
  ): Promise<PaymentState> {
    if (!this.payments.testMode) throw new ForbiddenException('only in test mode');
    const row = await this.cardPayment(receiptId);
    if (
      !row ||
      row.register_id !== deviceRegisterId ||
      row.method !== 'card' ||
      !row.reader_id ||
      row.status !== 'pending'
    ) {
      throw new NotFoundException('payment not found');
    }
    const readerId = row.reader_id;
    await this.withReader(readerId, async () => {
      // The reader works on another payment (or none): no test card for that one.
      if (!(await this.readerBusyWith(readerId, row.intent_id))) return;
      try {
        await this.payments
          .stripe()
          .testHelpers.terminal.readers.presentPaymentMethod(
            readerId,
            outcome === 'decline'
              ? { type: 'card_present', card_present: { number: '4000000000000002' } }
              : {},
          );
      } catch (err) {
        throw stripeFailure(err, 'test card');
      }
    });
    return this.paymentState(receiptId, deviceRegisterId);
  }

  /**
   * Connects a Stripe Terminal reader to a register: the registration code from the
   * reader's screen, or in test mode a simulated reader. A Terminal location is needed;
   * test mode creates one if STRIPE_TERMINAL_LOCATION is not set.
   */
  async connectReader(registerId: string, registrationCode: string | undefined): Promise<Register> {
    if (!this.payments.enabled) {
      throw new UnprocessableEntityException('card payments are not configured');
    }
    const [register] = await this.db.transaction((tx) =>
      this.registerRows(tx, `WHERE "id" = $1`, [registerId]),
    );
    if (!register) throw new NotFoundException('register not found');
    const code = this.payments.testMode ? 'simulated-wpe' : registrationCode?.trim();
    if (!code) throw new UnprocessableEntityException('a registration code is needed');
    const stripe = this.payments.stripe();
    try {
      const location = await this.terminalLocation(stripe);
      const reader = await stripe.terminal.readers.create({
        registration_code: code,
        label: register.name.slice(0, 64),
        location,
      });
      await this.db.transaction((tx) =>
        tx.query(`UPDATE "register" SET "stripe_reader_id" = $2 WHERE "id" = $1`, [
          registerId,
          reader.id,
        ]),
      );
    } catch (err) {
      if (err instanceof Stripe.errors.StripeError) throw stripeFailure(err, 'card reader');
      throw err;
    }
    return { ...register, cardReader: true };
  }

  private async terminalLocation(stripe: StripeApi): Promise<string> {
    if (this.env.STRIPE_TERMINAL_LOCATION) return this.env.STRIPE_TERMINAL_LOCATION;
    if (!this.payments.testMode) {
      throw new UnprocessableEntityException('STRIPE_TERMINAL_LOCATION is not set');
    }
    const location = await stripe.terminal.locations.create(
      {
        display_name: (this.env.STORE_LEGAL_NAME ?? 'zero-7').slice(0, 100),
        address: { line1: 'Teststrasse 1', city: 'Zürich', postal_code: '8000', country: 'CH' },
      },
      { idempotencyKey: 'zero7-pos-test-location' },
    );
    return location.id;
  }

  private async cardPayment(receiptId: string) {
    const [row] = await this.db.transaction((tx) =>
      tx.query<CardPaymentRow>(`SELECT * FROM "card_payment" WHERE "receipt_id" = $1`, [receiptId]),
    );
    return row ?? null;
  }

  /** True when the intent is cancelled now (false: it was paid or Stripe is unreachable). */
  private async cancelIntent(intentId: string): Promise<boolean> {
    try {
      const intent = await this.payments.stripe().paymentIntents.cancel(intentId);
      return intent.status === 'canceled';
    } catch {
      return false;
    }
  }

  private async closePayment(receiptId: string, error: string) {
    await this.db.transaction((tx) =>
      tx.query(
        `UPDATE "card_payment" SET "status" = 'failed', "error" = $2
          WHERE "receipt_id" = $1 AND "status" = 'pending'`,
        [receiptId, error.slice(0, 300)],
      ),
    );
  }

  private async booked(receiptId: string) {
    const receipt = await this.receiptById(receiptId);
    return receipt
      ? { receipt: { number: receipt.number, payableRappen: receipt.payableRappen } }
      : {};
  }

  /** Books a sale as priced when its payment started (receipt and completion event). */
  private async bookSnapshot(
    tx: Sql,
    receiptId: string,
    sessionId: string,
    method: CardMethod,
    sale: SaleSnapshot,
    paymentRef?: string,
    card?: CardDetails,
  ): Promise<void> {
    const { lines, location, createdBy, ...amounts } = sale;
    const receipt = await this.insertReceipt(tx, {
      id: receiptId,
      kind: 'sale',
      sessionId,
      payment: method,
      totalRappen: amounts.totalRappen,
      roundingRappen: amounts.roundingRappen,
      payableRappen: amounts.payableRappen,
      discountRappen: amounts.discountRappen,
      vat: amounts.vat,
      lines,
      ...(amounts.reason && { reason: amounts.reason }),
      ...(amounts.receiptDiscount && { receiptDiscount: amounts.receiptDiscount }),
      ...(paymentRef && { paymentRef }),
      ...(card && { card }),
      createdBy,
    });
    await enqueue(
      tx,
      createEvent('pos.receipt.completed', 'pos', {
        receiptNumber: receipt.number,
        sessionId,
        location,
        lines: eventLines(lines),
        totalRappen: amounts.payableRappen,
        payment: method,
      }),
      this.env.DB_SCHEMA,
    );
  }

  /** Books the receipt of a paid sale from its snapshot, once; true when it is booked. */
  private async bookPaid(receiptId: string, intent: Stripe.PaymentIntent): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `zero7-pos-receipt:${receiptId}`,
      ]);
      const [row] = await tx.query<CardPaymentRow>(
        `SELECT * FROM "card_payment" WHERE "receipt_id" = $1 FOR UPDATE`,
        [receiptId],
      );
      if (!row) return false;
      if (row.status !== 'pending') return row.status === 'booked';
      const card = cardDetails(intent);
      await this.bookSnapshot(tx, receiptId, row.session_id, row.method, row.sale, intent.id, card);
      await tx.query(`UPDATE "card_payment" SET "status" = 'booked' WHERE "receipt_id" = $1`, [
        receiptId,
      ]);
      return true;
    });
  }

  /**
   * The Stripe refund of a counter-receipt: found again by its metadata (also after
   * Stripe's idempotency keys expired) or created once. Stripe's own state is recorded.
   */
  private async settleRefund(receiptId: string): Promise<RefundStatus | undefined> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{
        intent_id: string;
        amount_rappen: number;
        stripe_refund_id: string | null;
        status: RefundStatus;
      }>(`SELECT * FROM "card_refund" WHERE "receipt_id" = $1`, [receiptId]),
    );
    if (!row) return undefined;
    if (row.status !== 'pending') return row.status;
    return this.sendRefund(receiptId, row);
  }

  private async sendRefund(
    receiptId: string,
    row: { intent_id: string; amount_rappen: number; stripe_refund_id: string | null },
  ): Promise<RefundStatus> {
    const stripe = this.payments.stripe();
    let refund: Stripe.Refund | undefined;
    if (row.stripe_refund_id) {
      // Only a look at a known refund: an error says nothing about the refund itself.
      try {
        refund = await stripe.refunds.retrieve(row.stripe_refund_id);
      } catch (err) {
        throw stripeFailure(err, 'refund');
      }
    }
    if (!refund) {
      // A failed search proves nothing (the refund may exist): the reservation stays.
      try {
        refund = await this.findRefund(stripe, row.intent_id, receiptId, row.amount_rappen);
      } catch (err) {
        throw stripeFailure(err, 'refund');
      }
    }
    try {
      refund ??= await stripe.refunds.create(
        {
          payment_intent: row.intent_id,
          amount: row.amount_rappen,
          metadata: { zero7ReceiptId: receiptId },
        },
        { idempotencyKey: `zero7-pos-refund:${receiptId}` },
      );
    } catch (err) {
      if (
        err instanceof Stripe.errors.StripeInvalidRequestError ||
        err instanceof Stripe.errors.StripeCardError
      ) {
        return this.recordRefund(receiptId, null, 'failed', err.message);
      }
      throw stripeFailure(err, 'refund');
    }
    const status: RefundStatus =
      refund.status === 'succeeded'
        ? 'succeeded'
        : refund.status === 'failed' || refund.status === 'canceled'
          ? 'failed'
          : 'pending';
    return this.recordRefund(receiptId, refund.id, status, refund.failure_reason ?? null);
  }

  /** A refund of this counter-receipt already at Stripe (all pages, newest first). */
  private async findRefund(
    stripe: StripeApi,
    intentId: string,
    receiptId: string,
    amount: number,
  ): Promise<Stripe.Refund | undefined> {
    let after: string | undefined;
    for (;;) {
      const page = await stripe.refunds.list({
        payment_intent: intentId,
        limit: 100,
        ...(after && { starting_after: after }),
      });
      const found = page.data.find(
        (r) => r.metadata?.zero7ReceiptId === receiptId && r.amount === amount,
      );
      if (found) return found;
      if (!page.has_more || page.data.length === 0) return undefined;
      after = page.data.at(-1)?.id;
    }
  }

  /**
   * Records Stripe's answer unless a final state is already stored; returns the stored one.
   * Only a refund Stripe reports as failed after it succeeded may leave 'succeeded'.
   */
  private async recordRefund(
    receiptId: string,
    refundId: string | null,
    status: RefundStatus,
    error: string | null,
  ): Promise<RefundStatus> {
    const [row] = await this.db.transaction(async (tx) => {
      const changed = await tx.query<{ status: RefundStatus; late: boolean }>(
        `UPDATE "card_refund" f SET "stripe_refund_id" = COALESCE($2, f."stripe_refund_id"),
           "status" = $3::varchar, "error" = $4, "updated_at" = now(), "checked_at" = now(),
           "settled_status" = COALESCE(f."settled_status",
             CASE WHEN $3::varchar <> 'pending' THEN $3::varchar END),
           "succeeded_at" = CASE WHEN $3::varchar = 'succeeded' THEN now() ELSE f."succeeded_at" END
          FROM (SELECT "receipt_id", "status" AS "before" FROM "card_refund"
                 WHERE "receipt_id" = $1 FOR UPDATE) old
          WHERE f."receipt_id" = old."receipt_id"
            AND (old."before" = 'pending'
                 -- Failed after it had succeeded: only on Stripe's word for this refund.
                 OR (old."before" = 'succeeded' AND $3::varchar = 'failed'
                     AND $2::varchar IS NOT NULL AND $2::varchar = f."stripe_refund_id"))
          RETURNING f."status", old."before" = 'succeeded' AS "late"`,
        [receiptId, refundId, status, error?.slice(0, 300) ?? null],
      );
      if (changed[0]?.late) {
        // The books took it as paid back: a correcting entry (bookkeeping.service.ts).
        await tx.query(
          `INSERT INTO "refund_correction" ("receipt_id") VALUES ($1) ON CONFLICT DO NOTHING`,
          [receiptId],
        );
        this.log.warn(`refund of receipt ${receiptId} failed after it had succeeded`);
      }
      return changed;
    });
    if (row) return row.status;
    // Unchanged (or already final): only the time of this look is kept.
    const [stored] = await this.db.transaction((tx) =>
      tx.query<{ status: RefundStatus }>(
        `UPDATE "card_refund" SET "checked_at" = now() WHERE "receipt_id" = $1 RETURNING "status"`,
        [receiptId],
      ),
    );
    return stored?.status ?? status;
  }

  async receiptByNumber(number: string): Promise<Receipt | null> {
    return this.findReceipt(`"number" = $1`, number);
  }

  /**
   * The receipt as printed and mailed (receipt-document.ts); null if there is none or it
   * is not this register's: copies of other registers only for store management.
   */
  async receiptDocument(
    number: string,
    access: ReceiptAccess,
    tx?: Sql,
  ): Promise<{ id: string; document: ReceiptDocument } | null> {
    const read = async (q: Sql) => {
      const receipt = await this.findReceipt(`"number" = $1`, number, q);
      if (!receipt) return null;
      const [extra] = await q.query<{
        original: string | null;
        register: string;
        register_id: string;
      }>(
        `SELECT o."number" AS "original", g."name" AS "register", g."id" AS "register_id"
           FROM "cash_session" s JOIN "register" g ON g."id" = s."register_id"
           LEFT JOIN "receipt" o ON o."id" = $2
          WHERE s."id" = $1`,
        [receipt.sessionId, receipt.refersTo ?? null],
      );
      if (!access.anyRegister && extra?.register_id !== access.registerId) return null;
      // Stripe refund of a counter-receipt: pending or refused is printed as such.
      const [refund] = await q.query<{ status: RefundStatus }>(
        `SELECT "status" FROM "card_refund" WHERE "receipt_id" = $1`,
        [receipt.id],
      );
      return {
        id: receipt.id,
        // Receipts before migration 0004 have no snapshot: today's seller.
        document: receiptDocument(receipt, receipt.store ?? this.store(), {
          ...(extra?.original && { originalNumber: extra.original }),
          ...(extra?.register && { register: extra.register }),
          ...(refund && refund.status !== 'succeeded' && { refund: refund.status }),
        }),
      };
    };
    return tx ? read(tx) : this.db.transaction(read);
  }

  /**
   * Sends a receipt by e-mail: an event for the notification service, which renders the
   * mail in the given language. The address is not stored here; the request is (who,
   * when). The device's id makes a retry send once; a few mails per receipt at most.
   */
  async emailReceipt(
    input: { id: string; number: string; to: string; locale: Locale },
    staffId: string,
    access: ReceiptAccess,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const found = await this.receiptDocument(input.number, access, tx);
      if (!found) throw new NotFoundException('receipt not found');
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`zero7-pos-email:${found.id}`]);
      const inserted = await tx.query(
        `INSERT INTO "receipt_email" ("id", "receipt_id", "requested_by") VALUES ($1, $2, $3)
         ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
        [input.id, found.id, staffId],
      );
      if (inserted.length === 0) {
        // The id is known: a retry of the same receipt is done, another receipt is an error.
        const [known] = await tx.query<{ receipt_id: string }>(
          `SELECT "receipt_id" FROM "receipt_email" WHERE "id" = $1`,
          [input.id],
        );
        if (known?.receipt_id !== found.id) {
          throw new ConflictException('e-mail request id already used');
        }
        return;
      }
      const [count] = await tx.query<{ n: string }>(
        `SELECT count(*) AS "n" FROM "receipt_email" WHERE "receipt_id" = $1`,
        [found.id],
      );
      if (Number(count?.n ?? 0) > MAX_EMAILS_PER_RECEIPT) {
        throw new UnprocessableEntityException('too many e-mails for this receipt');
      }
      await enqueue(
        tx,
        createEvent('pos.receipt.emailed', 'pos', {
          to: input.to,
          locale: input.locale,
          receipt: found.document,
        }),
        this.env.DB_SCHEMA,
      );
    });
  }

  private store(): StoreInfo {
    return {
      name: this.env.STORE_LEGAL_NAME ?? 'zero-7',
      address: this.env.STORE_ADDRESS,
      uid: this.env.STORE_UID,
      phone: this.env.STORE_PHONE,
      email: this.env.STORE_EMAIL,
    };
  }

  private receiptById(id: string): Promise<Receipt | null> {
    return this.findReceipt(`"id" = $1`, id);
  }

  private async findReceipt(where: string, value: string, tx?: Sql): Promise<Receipt | null> {
    const read = async (q: Sql) => {
      const [r] = await q.query<ReceiptRow>(`SELECT * FROM "receipt" WHERE ${where}`, [value]);
      return r ? receiptOf(r) : null;
    };
    return tx ? read(tx) : this.db.transaction(read);
  }

  /** Numbers, stores and journals a receipt (sale or counter-receipt). */
  private async insertReceipt(
    tx: Sql,
    r: Omit<Receipt, 'number' | 'createdAt' | 'store'>,
  ): Promise<Receipt> {
    const store = this.store();
    const year = new Date().getUTCFullYear();
    const counter = one(
      await tx.query<{ last: number }>(
        `INSERT INTO "receipt_counter" ("year", "last") VALUES ($1, 1)
         ON CONFLICT ("year") DO UPDATE SET "last" = "receipt_counter"."last" + 1
         RETURNING "last"`,
        [year],
      ),
    );
    const number = `${year}-${String(counter.last).padStart(6, '0')}`;
    const row = one(
      await tx.query<{ created_at: Date }>(
        `INSERT INTO "receipt" ("id", "number", "kind", "session_id", "payment", "total",
           "rounding", "payable", "discount", "lines", "vat", "refers_to", "reason",
           "receipt_discount", "store", "payment_ref", "card", "created_by", "tendered")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         RETURNING "created_at"`,
        [
          r.id,
          number,
          r.kind,
          r.sessionId,
          r.payment,
          r.totalRappen,
          r.roundingRappen,
          r.payableRappen,
          r.discountRappen,
          JSON.stringify(r.lines),
          JSON.stringify(r.vat),
          r.refersTo ?? null,
          r.reason ?? null,
          r.receiptDiscount ? JSON.stringify(r.receiptDiscount) : null,
          JSON.stringify(store),
          r.paymentRef ?? null,
          r.card ? JSON.stringify(r.card) : null,
          r.createdBy,
          r.tenderedRappen ?? null,
        ],
      ),
    );
    const receipt: Receipt = { ...r, store, number, createdAt: row.created_at.toISOString() };
    await this.journal(tx, 'receipt', receipt);
    return receipt;
  }

  /** Expected cash of the device's open session, shown before the drawer is counted. */
  async sessionCash(sessionId: string, deviceRegisterId: string): Promise<SessionCash> {
    return this.db.transaction(async (tx) => {
      await this.assertSessionOnDevice(tx, sessionId, deviceRegisterId);
      const [row] = await tx.query<{ opening_float: number; cash: string | null }>(
        `SELECT s."opening_float",
           (SELECT sum(r."payable") FROM "receipt" r
             WHERE r."session_id" = s."id" AND r."payment" = 'cash') AS "cash"
           FROM "cash_session" s WHERE s."id" = $1 AND s."closed_at" IS NULL`,
        [sessionId],
      );
      if (!row) throw new ConflictException('session is closed');
      const cash = Number(row.cash ?? 0);
      return {
        openingFloatRappen: row.opening_float,
        cashRappen: cash,
        expectedCashRappen: row.opening_float + cash,
      };
    });
  }

  /**
   * Sales whose number starts with the prefix (empty: all), newest first: the till picks
   * the receipt for a return from this list.
   */
  async findReceipts(prefix: string, limit: number): Promise<FoundReceipt[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{
        number: string;
        kind: ReceiptKind;
        payment: PaymentMethod;
        payable: number;
        created_at: Date;
        register_name: string;
      }>(
        `SELECT r."number", r."kind", r."payment", r."payable", r."created_at",
                g."name" AS "register_name"
           FROM "receipt" r
           JOIN "cash_session" s ON s."id" = r."session_id"
           JOIN "register" g ON g."id" = s."register_id"
          WHERE r."kind" = 'sale' AND r."number" LIKE $1
          ORDER BY r."created_at" DESC, r."number" DESC
          LIMIT $2`,
        [`${prefix}%`, limit],
      );
      return rows.map((r) => ({
        number: r.number,
        kind: r.kind,
        payment: r.payment,
        payableRappen: r.payable,
        createdAt: r.created_at.toISOString(),
        registerName: r.register_name,
      }));
    });
  }

  /** Receipts of the device's open session, newest first, with storno/return state. */
  async sessionReceipts(sessionId: string, deviceRegisterId: string): Promise<SessionReceipt[]> {
    return this.db.transaction(async (tx) => {
      await this.assertSessionOnDevice(tx, sessionId, deviceRegisterId);
      const [session] = await tx.query<{ closed_at: Date | null }>(
        `SELECT "closed_at" FROM "cash_session" WHERE "id" = $1`,
        [sessionId],
      );
      if (session?.closed_at) throw new ConflictException('session is closed');
      const rows = await tx.query<{
        id: string;
        number: string;
        kind: ReceiptKind;
        payment: PaymentMethod;
        total: number;
        payable: number;
        created_at: Date;
        stornoed: boolean;
        returned: boolean;
      }>(
        `SELECT r."id", r."number", r."kind", r."payment", r."total", r."payable", r."created_at",
           EXISTS (SELECT 1 FROM "receipt" c WHERE c."refers_to" = r."id" AND c."kind" = 'storno') AS "stornoed",
           EXISTS (SELECT 1 FROM "receipt" c WHERE c."refers_to" = r."id" AND c."kind" = 'return') AS "returned"
           FROM "receipt" r WHERE r."session_id" = $1 ORDER BY r."created_at" DESC, r."number" DESC`,
        [sessionId],
      );
      return rows.map((r) => ({
        id: r.id,
        number: r.number,
        kind: r.kind,
        payment: r.payment,
        totalRappen: r.total,
        payableRappen: r.payable,
        createdAt: r.created_at.toISOString(),
        stornoed: r.stornoed,
        returned: r.returned,
      }));
    });
  }

  /**
   * A sale with what can still be returned per line, for the return dialog: the lines,
   * no staff or internal ids. Null if the number is no sale.
   */
  async refundable(number: string): Promise<Refundable | null> {
    return this.db.transaction(async (tx) => {
      const receipt = await this.findReceipt(`"number" = $1`, number, tx);
      if (!receipt || receipt.kind !== 'sale') return null;
      const { stornoed, perVariant, soFar } = await this.refundsOf(tx, receipt.id);
      const before = (l: ReceiptLine) => perVariant.get(l.variantId);
      return {
        number: receipt.number,
        payment: receipt.payment,
        createdAt: receipt.createdAt,
        lines: receipt.lines.map((l) => ({
          variantId: l.variantId,
          name: l.name,
          quantity: l.quantity,
          netRappen: lineNet(l),
          left: l.quantity - (before(l)?.quantity ?? 0),
          refundedRappen: before(l)?.rappen ?? 0,
        })),
        stornoed,
        refunded: { totalRappen: soFar.totalRappen, payableRappen: soFar.payableRappen },
      };
    });
  }

  /** What earlier counter-receipts took back from a sale: per variant and in total. */
  private async refundsOf(
    tx: Sql,
    receiptId: string,
  ): Promise<{
    stornoed: boolean;
    any: boolean;
    perVariant: Map<string, { quantity: number; rappen: number }>;
    soFar: RefundedSoFar;
  }> {
    const rows = await tx.query<{
      kind: ReceiptKind;
      lines: ReceiptLine[];
      total: number;
      payable: number;
      vat: VatLine[];
    }>(`SELECT "kind", "lines", "total", "payable", "vat" FROM "receipt" WHERE "refers_to" = $1`, [
      receiptId,
    ]);
    const perVariant = new Map<string, { quantity: number; rappen: number }>();
    const vat = new Map<number, VatLine>();
    for (const r of rows) {
      for (const l of r.lines) {
        const sum = perVariant.get(l.variantId) ?? { quantity: 0, rappen: 0 };
        sum.quantity += l.quantity;
        sum.rappen += lineNet(l);
        perVariant.set(l.variantId, sum);
      }
      for (const v of r.vat) {
        const sum = vat.get(v.rateBp) ?? { rateBp: v.rateBp, grossRappen: 0, vatRappen: 0 };
        sum.grossRappen -= v.grossRappen;
        sum.vatRappen -= v.vatRappen;
        vat.set(v.rateBp, sum);
      }
    }
    return {
      stornoed: rows.some((r) => r.kind === 'storno'),
      any: rows.length > 0,
      perVariant,
      // Counter-receipts are stored negative; the sums here are what went back.
      soFar: {
        totalRappen: -rows.reduce((sum, r) => sum + r.total, 0),
        payableRappen: -rows.reduce((sum, r) => sum + r.payable, 0),
        vat: [...vat.values()],
      },
    };
  }

  /**
   * A counter-receipt. Storno: a whole sale of the same open session, once, before any
   * return. Return: chosen units of any sale, at most what is left. The money goes back
   * with the sale's payment method; cash only at the register with the cash drawer. The
   * device generates the id: a retry returns the stored counter-receipt.
   */
  /**
   * Storno or return; for Stripe payments Stripe pays it back after the counter-receipt is
   * booked (a retry with the same id sends the refund again if it was not issued yet).
   */
  async refund(
    input: Parameters<PosService['bookRefund']>[0],
    staffId: string,
    deviceRegisterId: string,
  ): Promise<Receipt> {
    const receipt = await this.bookRefund(input, staffId, deviceRegisterId);
    const refundStatus = await this.settleRefund(receipt.id);
    return refundStatus ? { ...receipt, refundStatus } : receipt;
  }

  private async bookRefund(
    input: {
      id: string;
      kind: 'storno' | 'return';
      sessionId: string;
      originalNumber: string;
      /** Return only: units per variant. */
      lines?: { variantId: string; quantity: number }[];
      reason: string;
      /** Amount shown to the customer (positive, before cash rounding). */
      expectedTotalRappen: number;
      /** What the till shows as paid out (positive, cash rounded). */
      expectedPayableRappen?: number;
    },
    staffId: string,
    deviceRegisterId: string,
  ): Promise<Receipt> {
    // Like sales: the session must belong to this device, also for a retry.
    await this.db.transaction((tx) =>
      this.assertSessionOnDevice(tx, input.sessionId, deviceRegisterId),
    );
    const replay = async (stored: Receipt): Promise<Receipt> => {
      const original = await this.findReceipt(`"number" = $1`, input.originalNumber);
      if (!isSameRefund(stored, input, original?.id)) {
        throw new ConflictException('receipt id already used');
      }
      return stored;
    };
    const existing = await this.receiptById(input.id);
    if (existing) return replay(existing);
    if (!input.reason.trim()) throw new UnprocessableEntityException('a refund needs a reason');

    try {
      return await this.db.transaction(async (tx) => {
        const [session] = await tx.query<{
          closed_at: Date | null;
          cash_drawer: boolean;
          location: string;
        }>(
          `SELECT s."closed_at", r."cash_drawer", r."location"
             FROM "cash_session" s JOIN "register" r ON r."id" = s."register_id"
            WHERE s."id" = $1 FOR SHARE OF s`,
          [input.sessionId],
        );
        if (!session) throw new NotFoundException('session not found');
        if (session.closed_at) throw new ConflictException('session is closed');

        await this.claimReceiptId(tx, input.id);
        const original = await this.findReceipt(`"number" = $1`, input.originalNumber, tx);
        if (!original || original.kind !== 'sale') throw new NotFoundException('receipt not found');
        // One refund of a sale at a time: what is left must not be refunded twice.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `zero7-pos-refund:${original.id}`,
        ]);
        const earlier = await this.refundsOf(tx, original.id);
        if (earlier.stornoed) throw new ConflictException('receipt is already cancelled');

        let wanted: Map<string, number>;
        if (input.kind === 'storno') {
          if (original.sessionId !== input.sessionId) {
            throw new UnprocessableEntityException(
              'only receipts of the open session can be cancelled',
            );
          }
          if (earlier.any)
            throw new ConflictException('receipt has returns; return the rest instead');
          wanted = new Map(original.lines.map((l) => [l.variantId, l.quantity]));
        } else {
          wanted = quantitiesOf(input.lines ?? []);
          if (wanted.size === 0)
            throw new UnprocessableEntityException('a receipt needs at least one line');
        }
        if (original.payment === 'cash' && !session.cash_drawer) {
          throw new UnprocessableEntityException('cash refunds only at the central register');
        }

        const lines: ReceiptLine[] = [];
        for (const [variantId, quantity] of wanted) {
          const line = original.lines.find((l) => l.variantId === variantId);
          if (!line) throw new UnprocessableEntityException('article not on the receipt');
          const before = earlier.perVariant.get(variantId) ?? { quantity: 0, rappen: 0 };
          let amount;
          try {
            amount = refundAmount(
              {
                quantity: line.quantity,
                netRappen: lineNet(line),
                refundedQuantity: before.quantity,
                refundedRappen: before.rappen,
              },
              quantity,
            );
          } catch (err) {
            if (err instanceof DiscountError) {
              throw new UnprocessableEntityException('more than is left to return');
            }
            throw err;
          }
          lines.push({
            variantId,
            sku: line.sku,
            name: line.name,
            quantity,
            unitPriceRappen: line.unitPriceRappen,
            vatRateBp: line.vatRateBp,
            netRappen: amount,
          });
        }
        const totals = refundTotals(lines, original.payment, earlier.soFar);
        if (
          -totals.totalRappen !== input.expectedTotalRappen ||
          (input.expectedPayableRappen !== undefined &&
            -totals.payableRappen !== input.expectedPayableRappen)
        ) {
          throw new ConflictException('refund amount has changed');
        }
        const receipt = await this.insertReceipt(tx, {
          id: input.id,
          kind: input.kind,
          sessionId: input.sessionId,
          payment: original.payment,
          ...totals,
          lines,
          refersTo: original.id,
          reason: input.reason.trim(),
          createdBy: staffId,
        });
        // Paid through Stripe: the refund is reserved with the counter-receipt (so the
        // units count as returned before money moves) and sent to Stripe after commit.
        if (original.paymentRef && totals.payableRappen !== 0) {
          if (!this.payments.enabled) {
            throw new UnprocessableEntityException('card payments are not configured');
          }
          await tx.query(
            `INSERT INTO "card_refund" ("receipt_id", "intent_id", "amount_rappen")
             VALUES ($1, $2, $3)`,
            [input.id, original.paymentRef, -totals.payableRappen],
          );
        }
        await enqueue(
          tx,
          createEvent('pos.receipt.refunded', 'pos', {
            receiptNumber: receipt.number,
            originalReceiptNumber: original.number,
            kind: input.kind,
            sessionId: input.sessionId,
            location: session.location as 'shop' | 'storeroom',
            lines: eventLines(lines),
            totalRappen: -totals.payableRappen,
            payment: original.payment,
          }),
          this.env.DB_SCHEMA,
        );
        return receipt;
      });
    } catch (err) {
      const stored = await this.receiptById(input.id);
      if (stored) return replay(stored);
      if (isUniqueViolation(err, 'receipt_one_storno')) {
        throw new ConflictException('receipt is already cancelled');
      }
      throw err;
    }
  }

  /** Closes a session with the counted cash and returns the daily closing (Z report). */
  async closeSession(
    sessionId: string,
    counted: number | undefined,
    staffId: string,
    deviceRegisterId: string,
    /** The expected cash the cashier counted against: refused when sales changed it since. */
    seenExpectedRappen?: number,
  ): Promise<ClosingReport> {
    // Only the session's own device settles and closes it, and only a valid closing.
    const countedCashRappen = counted ?? 0;
    await this.db.transaction(async (tx) => {
      await this.assertSessionOnDevice(tx, sessionId, deviceRegisterId);
      const register = await this.register(tx, deviceRegisterId);
      if (!register.cashDrawer && countedCashRappen !== 0) {
        throw new UnprocessableEntityException('only the central register counts cash');
      }
      // No silent zero: the central register is closed with the counted amount.
      if (register.cashDrawer && counted === undefined) {
        throw new UnprocessableEntityException('count the cash in the drawer first');
      }
    });
    await this.settleRunningPayments(sessionId, deviceRegisterId);
    return this.db.transaction(async (tx) => {
      await this.assertSessionOnDevice(tx, sessionId, deviceRegisterId);
      const [session] = await tx.query<SessionRow & { cash_drawer: boolean }>(
        `SELECT s.*, r."cash_drawer" FROM "cash_session" s
           JOIN "register" r ON r."id" = s."register_id"
          WHERE s."id" = $1 FOR UPDATE OF s`,
        [sessionId],
      );
      if (!session) throw new NotFoundException('session not found');
      if (session.closed_at) throw new ConflictException('session is already closed');
      if (!session.cash_drawer && countedCashRappen !== 0) {
        throw new UnprocessableEntityException('only the central register counts cash');
      }
      // A card/TWINT payment may still succeed: its receipt belongs to this session.
      const [running] = await tx.query(
        `SELECT 1 FROM "card_payment" WHERE "session_id" = $1 AND "status" = 'pending' LIMIT 1`,
        [sessionId],
      );
      if (running) throw new ConflictException('a card payment is still running');
      const receipts = await tx.query<{
        kind: ReceiptKind;
        payment: PaymentMethod;
        payable: number;
        discount: number;
        vat: VatLine[];
      }>(
        `SELECT "kind", "payment", "payable", "discount", "vat" FROM "receipt" WHERE "session_id" = $1`,
        [sessionId],
      );
      const byPayment: Record<PaymentMethod, number> = { cash: 0, card: 0, twint: 0 };
      const vatByRate = new Map<number, VatLine>();
      for (const r of receipts) {
        byPayment[r.payment] += r.payable;
        for (const v of r.vat) {
          const sum = vatByRate.get(v.rateBp) ?? { rateBp: v.rateBp, grossRappen: 0, vatRappen: 0 };
          sum.grossRappen += v.grossRappen;
          sum.vatRappen += v.vatRappen;
          vatByRate.set(v.rateBp, sum);
        }
      }
      const expected = session.opening_float + byPayment.cash;
      if (seenExpectedRappen !== undefined && seenExpectedRappen !== expected) {
        throw new ConflictException('the expected cash has changed');
      }
      const closed = one(
        await tx.query<{ closed_at: Date }>(
          `UPDATE "cash_session" SET "closed_at" = now(), "closed_by" = $2, "counted_cash" = $3,
           "expected_cash" = $4 WHERE "id" = $1 RETURNING "closed_at"`,
          [sessionId, staffId, countedCashRappen, expected],
        ),
      );
      const report: ClosingReport = {
        sessionId,
        registerId: session.register_id,
        openedAt: session.opened_at.toISOString(),
        closedAt: closed.closed_at.toISOString(),
        receipts: receipts.filter((r) => r.kind === 'sale').length,
        refunds: receipts.filter((r) => r.kind !== 'sale').length,
        byPayment,
        discountRappen: receipts.reduce((sum, r) => sum + r.discount, 0),
        vat: [...vatByRate.values()].sort((a, b) => b.rateBp - a.rateBp),
        openingFloatRappen: session.opening_float,
        expectedCashRappen: expected,
        countedCashRappen,
        differenceRappen: countedCashRappen - expected,
      };
      await this.journal(tx, 'session-closed', { ...report, staffId });
      return report;
    });
  }

  /** Checks the hash chain of the whole journal; returns the first broken entry. */
  async verifyJournal(): Promise<{ entries: number; brokenAt: number | null }> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<{
        seq: string;
        kind: JournalKind;
        at: Date;
        payload: unknown;
        hash: string;
      }>(`SELECT "seq", "kind", "at", "payload", "hash" FROM "journal_entry" ORDER BY "seq"`);
      const broken = verifyChain(
        rows.map((r) => ({ ...r, seq: Number(r.seq), at: r.at.toISOString() })),
      );
      return { entries: rows.length, brokenAt: broken ?? null };
    });
  }

  private async register(tx: Sql, id: string): Promise<{ cashDrawer: boolean }> {
    const [row] = await tx.query<{ cash_drawer: boolean }>(
      `SELECT "cash_drawer" FROM "register" WHERE "id" = $1`,
      [id],
    );
    if (!row) throw new NotFoundException('register not found');
    return { cashDrawer: row.cash_drawer };
  }

  /** Appends to the journal; the transaction-scoped lock serialises the hash chain. */
  private async journal(tx: Sql, kind: JournalKind, payload: unknown): Promise<void> {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('zero7-pos-journal'))`);
    const [last] = await tx.query<{ seq: string; hash: string }>(
      `SELECT "seq", "hash" FROM "journal_entry" ORDER BY "seq" DESC LIMIT 1`,
    );
    const seq = last ? Number(last.seq) + 1 : 1;
    // Millisecond precision, so the stored timestamp round-trips to the hashed value.
    const at = new Date().toISOString();
    const stored = JSON.parse(JSON.stringify(payload)) as unknown;
    const hash = entryHash(last?.hash ?? GENESIS_HASH, { seq, kind, at, payload: stored });
    await tx.query(
      `INSERT INTO "journal_entry" ("seq", "kind", "at", "payload", "hash") VALUES ($1, $2, $3, $4, $5)`,
      [seq, kind, at, JSON.stringify(stored), hash],
    );
  }
}
