import { Inject, Injectable } from '@nestjs/common';
import { vatRegistered } from '@zero7/shared';
import type { Db, Sql } from '@zero7/service-kit';
import {
  correctionEntry,
  entriesCsv,
  sessionEntry,
  type BookkeepingAccounts,
  type RefundCorrection,
  type SessionEntry,
  type SessionTotals,
} from './bookkeeping.js';
import type { Env } from './env.js';
import type { PaymentMethod } from './receipt.js';
import { DB, ENV } from './tokens.js';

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
}

/**
 * The books of the till (ADR-0012): every closed session is one compound entry (cash, card,
 * TWINT against revenue per VAT rate), a refund Stripe refuses late gets a correcting entry.
 * Exported as product-neutral CSV for a day or a period; the bookkeeping software imports it.
 */
@Injectable()
export class BookkeepingService {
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
  ) {}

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

  /** Sessions closed and corrections made from one Swiss calendar day to another (YYYY-MM-DD). */
  async entries(from: string, to: string): Promise<BookEntry[]> {
    return this.db.transaction(async (tx) => {
      const sessions = await tx.query<{
        id: string;
        name: string;
        closed_at: Date;
        payable: string | null;
        waiting: boolean;
      }>(
        `SELECT s."id", r."name", s."closed_at",
                (SELECT sum(x."payable") FROM "receipt" x WHERE x."session_id" = s."id") AS "payable",
                EXISTS (SELECT 1 FROM "receipt" x JOIN "card_refund" f ON f."receipt_id" = x."id"
                         WHERE x."session_id" = s."id" AND f."settled_status" IS NULL) AS "waiting"
           FROM "cash_session" s
           JOIN "register" r ON r."id" = s."register_id"
          WHERE s."closed_at" IS NOT NULL
            AND (s."closed_at" AT TIME ZONE 'Europe/Zurich')::date BETWEEN $1::date AND $2::date
          ORDER BY s."closed_at"`,
        [from, to],
      );
      const corrections = await tx.query<{
        receipt_id: string;
        number: string;
        created_at: Date;
        amount_rappen: number;
      }>(
        `SELECT c."receipt_id", x."number", c."created_at", f."amount_rappen"
           FROM "refund_correction" c
           JOIN "card_refund" f ON f."receipt_id" = c."receipt_id"
           JOIN "receipt" x ON x."id" = c."receipt_id"
          WHERE (c."created_at" AT TIME ZONE 'Europe/Zurich')::date BETWEEN $1::date AND $2::date
          ORDER BY c."created_at"`,
        [from, to],
      );
      return [
        ...sessions.map((r): BookEntry => ({
          kind: 'session',
          id: r.id,
          label: r.name,
          at: r.closed_at.toISOString(),
          amountRappen: Number(r.payable ?? 0),
          ...(r.waiting && { waiting: true }),
        })),
        ...corrections.map((r): BookEntry => ({
          kind: 'correction',
          id: r.receipt_id,
          label: r.number,
          at: r.created_at.toISOString(),
          amountRappen: r.amount_rappen,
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

  /**
   * The entries of a period as CSV, in the order they happened. A session whose refund still
   * waits for Stripe's answer is left out (store management sees it as waiting).
   */
  async csv(from: string, to: string): Promise<string> {
    const items = (await this.entries(from, to)).sort((a, b) => a.at.localeCompare(b.at));
    const entries: SessionEntry[] = [];
    await this.db.transaction(async (tx) => {
      for (const item of items) {
        const e = await this.entry(tx, item.kind, item.id);
        if (e) entries.push(e);
      }
    });
    return entriesCsv(entries);
  }
}
