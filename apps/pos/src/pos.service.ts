import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createEvent, type ReceiptDocument } from '@zero7/contracts';
import {
  exceedsDiscountLimit,
  refundAmount,
  truncate,
  DiscountError,
  type Discount,
  type Locale,
} from '@zero7/shared';
import { enqueue, type Sql } from '@zero7/messaging';
import type { Db } from '@zero7/service-kit';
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
import { CATALOG, DB, ENV } from './tokens.js';

export interface Register {
  id: string;
  name: string;
  cashDrawer: boolean;
  location: 'shop' | 'storeroom';
  /** A device is paired with the register (spec A2). */
  paired: boolean;
}

/** Pairing codes: unambiguous characters only (no 0/O, 1/I/L). */
const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PAIRING_CODE_LENGTH = 10;

export function normalisePairingCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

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
    >,
    @Inject(CATALOG) private readonly catalog: Catalog,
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
    }>(
      `SELECT "id", "name", "cash_drawer", "location", "paired_at" FROM "register" ${where} ORDER BY "name"`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cashDrawer: r.cash_drawer,
      location: r.location,
      paired: r.paired_at !== null,
    }));
  }

  async createRegister(input: Omit<Register, 'id' | 'paired'>): Promise<Register> {
    const register = { id: randomUUID(), ...input, paired: false };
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
        [sha256(normalisePairingCode(code))],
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
    input: {
      id: string;
      sessionId: string;
      payment: PaymentMethod;
      expectedTotalRappen: number;
      lines: { variantId: string; quantity: number; discount?: Discount }[];
      /** Discount on the whole receipt, after the line discounts. */
      discount?: Discount;
      /** Required with any discount. */
      reason?: string;
    },
    staffId: string,
    credentials: Record<string, string>,
    deviceRegisterId: string,
    /** Store management may give any discount; others up to POS_DISCOUNT_LIMIT_PERCENT. */
    unlimitedDiscount = false,
  ): Promise<Receipt> {
    await this.db.transaction((tx) =>
      this.assertSessionOnDevice(tx, input.sessionId, deviceRegisterId),
    );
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
    if ([...quantities.values()].some((q) => q > MAX_LINE_QUANTITY)) {
      throw new UnprocessableEntityException('quantity too high');
    }

    try {
      const variants = await this.catalog.variants([...quantities.keys()], credentials);
      const lines = [...quantities].map(([variantId, quantity]) => {
        const v = variants.get(variantId);
        if (!v) throw new UnprocessableEntityException(`unknown variant ${variantId}`);
        const discount = discounts.get(variantId);
        return { ...v, quantity, ...(discount && { discount }) };
      });
      return await this.db.transaction(async (tx) => {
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
        const { lines: booked, ...amounts } = totals;
        const receipt = await this.insertReceipt(tx, {
          id: input.id,
          kind: 'sale',
          sessionId: input.sessionId,
          payment: input.payment,
          ...amounts,
          lines: booked,
          ...(discounted && { reason: input.reason!.trim() }),
          ...(input.discount && { receiptDiscount: input.discount }),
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
      return {
        id: receipt.id,
        // Receipts before migration 0004 have no snapshot: today's seller.
        document: receiptDocument(receipt, receipt.store ?? this.store(), {
          ...(extra?.original && { originalNumber: extra.original }),
          ...(extra?.register && { register: extra.register }),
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
           "receipt_discount", "store", "created_by")
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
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
          r.createdBy,
        ],
      ),
    );
    const receipt: Receipt = { ...r, store, number, createdAt: row.created_at.toISOString() };
    await this.journal(tx, 'receipt', receipt);
    return receipt;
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
  async refund(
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
    countedCashRappen: number,
    staffId: string,
    deviceRegisterId: string,
  ): Promise<ClosingReport> {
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
