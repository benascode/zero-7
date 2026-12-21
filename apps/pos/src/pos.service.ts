import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createEvent } from '@zero7/contracts';
import { truncate } from '@zero7/shared';
import { enqueue, type Sql } from '@zero7/messaging';
import type { Db } from '@zero7/service-kit';
import type { Catalog } from './catalog.js';
import type { Env } from './env.js';
import { entryHash, GENESIS_HASH, verifyChain, type JournalKind } from './journal.js';
import {
  receiptTotals,
  ReceiptRuleError,
  type PaymentMethod,
  type PricedLine,
  type VatLine,
} from './receipt.js';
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

export interface Receipt {
  id: string;
  number: string;
  sessionId: string;
  payment: PaymentMethod;
  totalRappen: number;
  roundingRappen: number;
  payableRappen: number;
  lines: PricedLine[];
  vat: VatLine[];
  createdBy: string;
  createdAt: string;
}

export interface ClosingReport {
  sessionId: string;
  registerId: string;
  openedAt: string;
  closedAt: string;
  receipts: number;
  byPayment: Record<PaymentMethod, number>;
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

/** Postgres unique violation. */
const isUniqueViolation = (err: unknown, constraint?: string) => {
  const e = err as { code?: string; constraint?: string };
  return e.code === '23505' && (constraint === undefined || e.constraint === constraint);
};

/** Per variant and receipt; keeps totals far below the integer columns. */
const MAX_LINE_QUANTITY = 1000;
/** CHF 100'000 per receipt. */
const MAX_RECEIPT_RAPPEN = 10_000_000;

/** A retry must repeat the stored sale exactly, otherwise its id was reused. */
export function isSameSale(
  stored: Pick<Receipt, 'sessionId' | 'payment' | 'lines' | 'totalRappen'>,
  sessionId: string,
  payment: PaymentMethod,
  quantities: ReadonlyMap<string, number>,
  expectedTotalRappen: number,
): boolean {
  // The total agreed on the device (before cash rounding), not today's prices: a genuine
  // retry stays valid after a price change, a different sale with the same id does not.
  return (
    stored.sessionId === sessionId &&
    stored.payment === payment &&
    stored.totalRappen === expectedTotalRappen &&
    stored.lines.length === quantities.size &&
    stored.lines.every((l) => quantities.get(l.variantId) === l.quantity)
  );
}

@Injectable()
export class PosService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Pick<Env, 'DB_SCHEMA'>,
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
      lines: { variantId: string; quantity: number }[];
    },
    staffId: string,
    credentials: Record<string, string>,
    deviceRegisterId: string,
  ): Promise<Receipt> {
    await this.db.transaction((tx) =>
      this.assertSessionOnDevice(tx, input.sessionId, deviceRegisterId),
    );
    const quantities = new Map<string, number>();
    for (const l of input.lines) {
      quantities.set(l.variantId, (quantities.get(l.variantId) ?? 0) + l.quantity);
    }
    const replay = (stored: Receipt): Receipt => {
      if (
        !isSameSale(stored, input.sessionId, input.payment, quantities, input.expectedTotalRappen)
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
      const lines: PricedLine[] = [...quantities].map(([variantId, quantity]) => {
        const v = variants.get(variantId);
        if (!v) throw new UnprocessableEntityException(`unknown variant ${variantId}`);
        return { ...v, quantity };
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
          totals = receiptTotals(lines, input.payment, { cashDrawer: session.cash_drawer });
        } catch (err) {
          if (err instanceof ReceiptRuleError) throw new UnprocessableEntityException(err.message);
          throw err;
        }
        if (totals.totalRappen > MAX_RECEIPT_RAPPEN) {
          throw new UnprocessableEntityException('receipt total too high');
        }
        if (totals.totalRappen !== input.expectedTotalRappen) {
          throw new ConflictException('prices have changed');
        }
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
            `INSERT INTO "receipt" ("id", "number", "session_id", "payment", "total", "rounding",
             "payable", "lines", "vat", "created_by")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING "created_at"`,
            [
              input.id,
              number,
              input.sessionId,
              input.payment,
              totals.totalRappen,
              totals.roundingRappen,
              totals.payableRappen,
              JSON.stringify(lines),
              JSON.stringify(totals.vat),
              staffId,
            ],
          ),
        );
        const receipt: Receipt = {
          id: input.id,
          number,
          sessionId: input.sessionId,
          payment: input.payment,
          ...totals,
          lines,
          createdBy: staffId,
          createdAt: row.created_at.toISOString(),
        };
        await this.journal(tx, 'receipt', receipt);
        await enqueue(
          tx,
          createEvent('pos.receipt.completed', 'pos', {
            receiptNumber: number,
            sessionId: input.sessionId,
            location: session.location as 'shop' | 'storeroom',
            lines: lines.map((l) => ({
              sku: l.sku,
              variantId: l.variantId,
              quantity: l.quantity,
              unitPriceRappen: l.unitPriceRappen,
              name: truncate(l.name, 200),
            })),
            totalRappen: totals.payableRappen,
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

  private receiptById(id: string): Promise<Receipt | null> {
    return this.findReceipt(`"id" = $1`, id);
  }

  private async findReceipt(where: string, value: string): Promise<Receipt | null> {
    return this.db.transaction(async (tx) => {
      const [r] = await tx.query<{
        id: string;
        number: string;
        session_id: string;
        payment: PaymentMethod;
        total: number;
        rounding: number;
        payable: number;
        lines: PricedLine[];
        vat: VatLine[];
        created_by: string;
        created_at: Date;
      }>(`SELECT * FROM "receipt" WHERE ${where}`, [value]);
      return r
        ? {
            id: r.id,
            number: r.number,
            sessionId: r.session_id,
            payment: r.payment,
            totalRappen: r.total,
            roundingRappen: r.rounding,
            payableRappen: r.payable,
            lines: r.lines,
            vat: r.vat,
            createdBy: r.created_by,
            createdAt: r.created_at.toISOString(),
          }
        : null;
    });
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
      const receipts = await tx.query<{ payment: PaymentMethod; payable: number; vat: VatLine[] }>(
        `SELECT "payment", "payable", "vat" FROM "receipt" WHERE "session_id" = $1`,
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
        receipts: receipts.length,
        byPayment,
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
