import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { vatRegistered } from '@zero7/shared';
import type { Db, Sql } from '@zero7/service-kit';
import { Bexio, BexioRejected } from './bexio.js';
import {
  correctionEntry,
  correctionReference,
  entriesCsv,
  sessionEntry,
  sessionReference,
  type BookkeepingAccounts,
  type RefundCorrection,
  type SessionEntry,
  type SessionTotals,
} from './bookkeeping.js';
import type { Env } from './env.js';
import type { PaymentMethod } from './receipt.js';
import { BEXIO, DB, ENV } from './tokens.js';

export type BexioStatus = 'pending' | 'sending' | 'booked' | 'failed';
export type EntryKind = 'session' | 'correction';

/** An entry of a day as store management sees it: a closed session or a correction. */
export interface BookEntry {
  kind: EntryKind;
  id: string;
  /** Register of a session; receipt number of a correction. */
  label: string;
  at: string;
  amountRappen: number;
  /** A refund of the session waits for Stripe's answer: not booked yet. */
  waiting?: boolean;
  bexio?: { status: BexioStatus; error?: string };
}

/** An entry still "sending" this long had its answer lost: bexio is asked before again. */
const STALE_SENDING_MINUTES = 5;

/**
 * The books of the till (ADR-0010): every closed session is one compound entry (cash, card,
 * TWINT against revenue per VAT rate), a refund Stripe refuses late gets a correcting entry.
 * As CSV per day, and with a bexio token sent to bexio once each (queued in the closing
 * transaction, sent in the background, found again by its reference after a lost answer).
 */
@Injectable()
export class BookkeepingService {
  private readonly log = new Logger('Bookkeeping');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV)
    private readonly env: Pick<
      Env,
      | 'STORE_UID'
      | 'BOOKKEEPING_ACCOUNT_CASH'
      | 'BOOKKEEPING_ACCOUNT_CARD'
      | 'BOOKKEEPING_ACCOUNT_TWINT'
      | 'BOOKKEEPING_ACCOUNT_REVENUE'
      | 'BOOKKEEPING_ACCOUNT_ROUNDING'
      | 'BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE'
      | 'BOOKKEEPING_ACCOUNT_REFUNDS_DUE'
    >,
    @Inject(BEXIO) private readonly bexio: Bexio | null,
  ) {}

  get bexioEnabled(): boolean {
    return this.bexio !== null;
  }

  private accounts(): BookkeepingAccounts {
    return {
      cash: this.env.BOOKKEEPING_ACCOUNT_CASH,
      card: this.env.BOOKKEEPING_ACCOUNT_CARD,
      twint: this.env.BOOKKEEPING_ACCOUNT_TWINT,
      revenue: this.env.BOOKKEEPING_ACCOUNT_REVENUE,
      rounding: this.env.BOOKKEEPING_ACCOUNT_ROUNDING,
      cashDifference: this.env.BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE,
      refundsDue: this.env.BOOKKEEPING_ACCOUNT_REFUNDS_DUE,
    };
  }

  /**
   * What a closed session took, from its receipts; null while it is open or one of its
   * Stripe refunds has no answer yet. Refunds count with Stripe's first final answer.
   */
  private async totals(q: Sql, sessionId: string): Promise<SessionTotals | null> {
    const [session] = await q.query<{
      closed_at: Date | null;
      name: string;
      counted_cash: number | null;
      expected_cash: number | null;
    }>(
      `SELECT s."closed_at", s."counted_cash", s."expected_cash", r."name"
         FROM "cash_session" s JOIN "register" r ON r."id" = s."register_id"
        WHERE s."id" = $1`,
      [sessionId],
    );
    if (!session?.closed_at) return null;
    const receipts = await q.query<{
      payment: PaymentMethod;
      total: number;
      rounding: number;
      payable: number;
      vat: { rateBp: number; grossRappen: number }[];
      store: { uid?: string } | null;
      refund: 'succeeded' | 'failed' | 'open' | null;
    }>(
      `SELECT x."payment", x."total", x."rounding", x."payable", x."vat", x."store",
              CASE WHEN f."receipt_id" IS NULL THEN NULL
                   ELSE COALESCE(f."settled_status", 'open') END AS "refund"
         FROM "receipt" x LEFT JOIN "card_refund" f ON f."receipt_id" = x."id"
        WHERE x."session_id" = $1`,
      [sessionId],
    );
    if (receipts.some((r) => r.refund === 'open')) return null;
    const byPayment: Record<PaymentMethod, number> = { cash: 0, card: 0, twint: 0 };
    const vat = new Map<number, number>();
    let refundsDue = 0;
    for (const r of receipts) {
      if (r.refund === 'failed') refundsDue -= r.payable;
      else byPayment[r.payment] += r.payable;
      // VAT as on the receipt: only a seller registered then (UID with MWST) shows it.
      if (!vatRegistered(r.store ? r.store.uid : this.env.STORE_UID)) continue;
      for (const v of r.vat) vat.set(v.rateBp, (vat.get(v.rateBp) ?? 0) + v.grossRappen);
    }
    return {
      sessionId,
      register: session.name,
      closedAt: session.closed_at,
      byPayment,
      vat: [...vat].map(([rateBp, grossRappen]) => ({ rateBp, grossRappen })),
      totalRappen: receipts.reduce((s, r) => s + r.total, 0),
      roundingRappen: receipts.reduce((s, r) => s + r.rounding, 0),
      differenceRappen: (session.counted_cash ?? 0) - (session.expected_cash ?? 0),
      refundsDueRappen: refundsDue,
    };
  }

  private async correction(q: Sql, receiptId: string): Promise<RefundCorrection | null> {
    const [row] = await q.query<{
      number: string;
      payment: PaymentMethod;
      amount_rappen: number;
      created_at: Date;
    }>(
      `SELECT x."number", x."payment", f."amount_rappen", c."created_at"
         FROM "refund_correction" c
         JOIN "card_refund" f ON f."receipt_id" = c."receipt_id"
         JOIN "receipt" x ON x."id" = c."receipt_id"
        WHERE c."receipt_id" = $1`,
      [receiptId],
    );
    if (!row || row.payment === 'cash') return null;
    return {
      receiptId,
      receiptNumber: row.number,
      payment: row.payment,
      amountRappen: row.amount_rappen,
      createdAt: row.created_at,
    };
  }

  /** Sessions closed and corrections made on a Swiss calendar day (YYYY-MM-DD). */
  async day(date: string): Promise<BookEntry[]> {
    return this.db.transaction(async (tx) => {
      const sessions = await tx.query<{
        id: string;
        name: string;
        closed_at: Date;
        payable: string | null;
        waiting: boolean;
        status: BexioStatus | null;
        error: string | null;
      }>(
        `SELECT s."id", r."name", s."closed_at",
                (SELECT sum(x."payable") FROM "receipt" x WHERE x."session_id" = s."id") AS "payable",
                EXISTS (SELECT 1 FROM "receipt" x JOIN "card_refund" f ON f."receipt_id" = x."id"
                         WHERE x."session_id" = s."id" AND f."settled_status" IS NULL) AS "waiting",
                b."status", b."error"
           FROM "cash_session" s
           JOIN "register" r ON r."id" = s."register_id"
           LEFT JOIN "bexio_export" b ON b."session_id" = s."id"
          WHERE s."closed_at" IS NOT NULL
            AND (s."closed_at" AT TIME ZONE 'Europe/Zurich')::date = $1::date
          ORDER BY s."closed_at"`,
        [date],
      );
      const corrections = await tx.query<{
        receipt_id: string;
        number: string;
        created_at: Date;
        amount_rappen: number;
        status: BexioStatus | null;
        error: string | null;
      }>(
        `SELECT c."receipt_id", x."number", c."created_at", f."amount_rappen", b."status", b."error"
           FROM "refund_correction" c
           JOIN "card_refund" f ON f."receipt_id" = c."receipt_id"
           JOIN "receipt" x ON x."id" = c."receipt_id"
           LEFT JOIN "bexio_export" b ON b."correction_id" = c."receipt_id"
          WHERE (c."created_at" AT TIME ZONE 'Europe/Zurich')::date = $1::date
          ORDER BY c."created_at"`,
        [date],
      );
      const bexio = (status: BexioStatus | null, error: string | null) =>
        status ? { bexio: { status, ...(error && { error }) } } : {};
      return [
        ...sessions.map((r): BookEntry => ({
          kind: 'session',
          id: r.id,
          label: r.name,
          at: r.closed_at.toISOString(),
          amountRappen: Number(r.payable ?? 0),
          ...(r.waiting && { waiting: true }),
          ...bexio(r.status, r.error),
        })),
        ...corrections.map((r): BookEntry => ({
          kind: 'correction',
          id: r.receipt_id,
          label: r.number,
          at: r.created_at.toISOString(),
          amountRappen: r.amount_rappen,
          ...bexio(r.status, r.error),
        })),
      ];
    });
  }

  private async entry(q: Sql, kind: EntryKind, id: string): Promise<SessionEntry | null> {
    if (kind === 'correction') {
      const c = await this.correction(q, id);
      return c && correctionEntry(c, this.accounts());
    }
    const totals = await this.totals(q, id);
    return totals && sessionEntry(totals, this.accounts());
  }

  /** The entries of a day as CSV (sessions still waiting for a refund answer left out). */
  async dayCsv(date: string): Promise<string> {
    const items = await this.day(date);
    const entries: SessionEntry[] = [];
    await this.db.transaction(async (tx) => {
      for (const item of items) {
        const e = await this.entry(tx, item.kind, item.id);
        if (e) entries.push(e);
      }
    });
    return entriesCsv(entries);
  }

  /** Queues an entry for bexio (after closing, or again after a refusal). */
  async queue(kind: EntryKind, id: string): Promise<void> {
    if (!this.bexio) throw new ConflictException('bexio is not configured');
    await this.db.transaction(async (q) => {
      const [exists] = await q.query(
        kind === 'session'
          ? `SELECT 1 FROM "cash_session" WHERE "id" = $1 AND "closed_at" IS NOT NULL`
          : `SELECT 1 FROM "refund_correction" WHERE "receipt_id" = $1`,
        [id],
      );
      if (!exists) throw new NotFoundException('entry not found');
      await q.query(
        `INSERT INTO "bexio_export" ("reference", "session_id", "correction_id") VALUES ($1, $2, $3)
         ON CONFLICT ("reference") DO UPDATE SET "status" = 'pending', "error" = NULL,
           "updated_at" = now()
           WHERE "bexio_export"."status" = 'failed'`,
        kind === 'session' ? [sessionReference(id), id, null] : [correctionReference(id), null, id],
      );
    });
  }

  /** Sends queued entries (one replica at a time); failures wait for the next run. */
  async sweep(now = new Date()): Promise<void> {
    if (!this.bexio) return;
    await this.db.transaction(async (lock) => {
      const [row] = await lock.query<{ got: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtext('zero7-pos-bexio')) AS "got"`,
      );
      if (!row?.got) return;
      const open = await this.db.transaction((tx) =>
        tx.query<{
          reference: string;
          session_id: string | null;
          correction_id: string | null;
          status: BexioStatus;
        }>(
          // Sessions whose refunds still wait for Stripe are skipped before the limit, so
          // they cannot hold up ready entries.
          `SELECT b."reference", b."session_id", b."correction_id", b."status"
             FROM "bexio_export" b
            WHERE (b."status" = 'pending'
                   OR (b."status" = 'sending'
                       AND b."updated_at" < $1::timestamptz - make_interval(mins => $2)))
              AND NOT EXISTS (
                SELECT 1 FROM "receipt" x JOIN "card_refund" f ON f."receipt_id" = x."id"
                 WHERE x."session_id" = b."session_id" AND f."settled_status" IS NULL)
            ORDER BY b."updated_at" LIMIT 50`,
          [now.toISOString(), STALE_SENDING_MINUTES],
        ),
      );
      for (const o of open) {
        const [kind, id] = o.session_id
          ? (['session', o.session_id] as const)
          : (['correction', o.correction_id!] as const);
        await this.send(o.reference, kind, id, o.status);
      }
    });
  }

  private async send(
    reference: string,
    kind: EntryKind,
    id: string,
    status: BexioStatus,
  ): Promise<void> {
    const bexio = this.bexio!;
    if (status === 'sending') {
      // The answer was lost: the entry may be in bexio already. Until bexio can say so, the
      // entry stays "sending" and is never sent a second time blindly.
      let found: number | undefined;
      try {
        found = await bexio.findEntry(reference);
      } catch (err) {
        this.log.warn(`bexio lookup ${reference}: ${String(err)}`);
        // Still "sending"; to the back of the queue until the next look.
        await this.db.transaction((tx) =>
          tx.query(`UPDATE "bexio_export" SET "updated_at" = now() WHERE "reference" = $1`, [
            reference,
          ]),
        );
        return;
      }
      if (found !== undefined) return this.mark(reference, 'booked', null, found);
    }
    try {
      const entry = await this.db.transaction((tx) => this.entry(tx, kind, id));
      // A refund of the session still waits for Stripe: next run.
      if (!entry) return;
      // Nothing taken (no receipts): nothing to book.
      if (entry.lines.length === 0) return await this.mark(reference, 'booked', null, null);
      await this.mark(reference, 'sending', null, null);
      const entryId = await bexio.book(entry, this.accounts());
      await this.mark(reference, 'booked', null, entryId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.warn(`bexio ${reference}: ${message}`);
      // Refused before or by the booking call: nothing booked; fixed and sent again from
      // store management. Otherwise the state stays (pending, or sending: looked up first).
      if (err instanceof BexioRejected) await this.mark(reference, 'failed', message, null);
    }
  }

  private async mark(
    reference: string,
    status: BexioStatus,
    error: string | null,
    entryId: number | null,
  ): Promise<void> {
    await this.db.transaction((tx) =>
      tx.query(
        `UPDATE "bexio_export" SET "status" = $2, "error" = $3,
           "manual_entry_id" = COALESCE($4, "manual_entry_id"), "updated_at" = now()
          WHERE "reference" = $1`,
        [reference, status, error?.slice(0, 300) ?? null, entryId],
      ),
    );
  }
}
