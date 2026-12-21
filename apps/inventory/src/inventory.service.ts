import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { createEvent } from '@zero7/contracts';
import { enqueue } from '@zero7/messaging';
import type { Db, Sql } from '@zero7/service-kit';
import { DB, ENV } from './tokens.js';
import type { Env } from './env.js';
import type { SoldByVariant } from './event-handlers.js';
import {
  applyMovements,
  changeReason,
  total,
  type BookedMovement,
  type Location,
  type MovementRequest,
  type VariantState,
} from './stock.js';

export interface StockView {
  variantId: string;
  sku: string;
  onHand: Record<Location, number>;
  total: number;
  minStock: number | null;
  supplier: string | null;
  averageCost: number | null;
  lastCost: number | null;
}

/** Starting stock of one variant (zero7ctl stock import). */
export interface OpeningItem {
  variantId: string;
  sku: string;
  shop: number;
  storeroom: number;
  /** Purchase price per piece in Rappen excluding VAT. */
  unitCost?: number;
  minStock?: number;
  supplier?: string;
}

export interface OpeningResult {
  imported: string[];
  /** Variants that already have bookings: their stock is never overwritten. */
  skipped: string[];
}

/** Same order as the plain `sort()` of bookIn, so both take the row locks in one order. */
const byVariantId = (a: { variantId: string }, b: { variantId: string }) =>
  a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0;

interface VariantRow {
  variant_id: string;
  sku: string;
  average_cost: number | null;
  last_cost: number | null;
  min_stock: number | null;
  supplier: string | null;
}

/** Stock bookings. Every booking is one transaction: journal, levels, outbox. */
@Injectable()
export class InventoryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Books in one transaction; a supplier given with a receipt is set in the same one.
   * With a request id a retry returns the first booking instead of booking again; the
   * same id with other content is a conflict.
   */
  book(
    requests: MovementRequest[],
    staffUserId: string | null,
    supplier?: { variantId: string; sku: string; supplier: string },
    requestId?: string,
  ): Promise<BookedMovement[]> {
    return this.db.transaction(async (tx) => {
      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ requests, supplier: supplier ?? null }))
        .digest('hex');
      if (requestId) {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtext('request:' || $1))`, [requestId]);
        const [done] = await tx.query<{
          fingerprint: string;
          result: BookedMovement[];
        }>(`SELECT "fingerprint", "result" FROM "stock_request" WHERE "id" = $1`, [requestId]);
        if (done) {
          if (done.fingerprint !== fingerprint) {
            throw new ConflictException('request id already used for another booking');
          }
          return done.result;
        }
      }
      await this.assertNoFullStocktake(tx);
      if (supplier) {
        await this.setVariantIn(tx, supplier.variantId, supplier.sku, {
          supplier: supplier.supplier,
        });
      }
      const booked = await this.bookIn(tx, requests, staffUserId);
      if (requestId) {
        await tx.query(
          `INSERT INTO "stock_request" ("id", "fingerprint", "result") VALUES ($1, $2, $3)`,
          [requestId, fingerprint, JSON.stringify(booked)],
        );
      }
      return booked;
    });
  }

  /**
   * Imports starting stock. Only variants that were never booked or imported (revision 0)
   * are imported, so a repeated import (or one after the first sale) changes nothing;
   * skipped variants are reported. A zero opening stock still counts as imported and
   * publishes a zero snapshot, so the shop stops selling units an older installation
   * still listed. Minimum stock and supplier are set when given, the purchase price
   * only when none is known yet.
   */
  importOpening(
    items: OpeningItem[],
    reference: string,
    staffUserId: string | null,
  ): Promise<OpeningResult> {
    return this.db.transaction(async (tx) => {
      await this.assertNoFullStocktake(tx);
      const result: OpeningResult = { imported: [], skipped: [] };
      for (const item of [...items].sort(byVariantId)) {
        await this.lock(tx, item.variantId, item.sku);
        const booked = await tx.query(
          `SELECT 1 FROM "variant" WHERE "variant_id" = $1 AND "revision" > 0`,
          [item.variantId],
        );
        if (booked.length > 0) {
          result.skipped.push(item.variantId);
          continue;
        }
        const quantities: [Location, number][] = [
          ['shop', item.shop],
          ['storeroom', item.storeroom],
        ];
        const requests: MovementRequest[] = quantities
          .filter(([, quantity]) => quantity > 0)
          .map(([location, quantity]) => ({
            variantId: item.variantId,
            sku: item.sku,
            location,
            type: 'opening',
            quantity,
            unitCost: item.unitCost,
            reference,
          }));
        if (requests.length > 0) {
          await this.bookIn(tx, requests, staffUserId);
        } else {
          const [{ revision, online_sold } = { revision: '0', online_sold: '0' }] = await tx.query<{
            revision: string;
            online_sold: string;
          }>(
            `UPDATE "variant" SET "revision" = "revision" + 1 WHERE "variant_id" = $1
             RETURNING "revision", "online_sold"`,
            [item.variantId],
          );
          await enqueue(
            tx,
            createEvent('inventory.stock.changed', 'inventory', {
              sku: item.sku,
              variantId: item.variantId,
              revision: Number(revision),
              reason: changeReason('opening'),
              onHand: [
                { location: 'shop', quantity: 0 },
                { location: 'storeroom', quantity: 0 },
              ],
              onlineSold: Number(online_sold),
            }),
            this.env.DB_SCHEMA,
          );
        }
        await tx.query(
          `UPDATE "variant" SET "sku" = $2,
             "min_stock" = COALESCE($3, "min_stock"),
             "supplier" = COALESCE($4, "supplier"),
             "average_cost" = COALESCE("average_cost", $5),
             "last_cost" = COALESCE("last_cost", $5),
             "updated_at" = now()
           WHERE "variant_id" = $1`,
          [
            item.variantId,
            item.sku,
            item.minStock ?? null,
            item.supplier ?? null,
            item.unitCost ?? null,
          ],
        );
        result.imported.push(item.variantId);
      }
      return result;
    });
  }

  /** Net units sold per variant and location for one order or receipt (sales minus returns). */
  /**
   * The cutover: when this service's database was created (its first migration). Orders
   * placed since then reach it with their sale; older ones never will.
   */
  async cutover(tx: Sql): Promise<Date | null> {
    const [row] = await tx.query<{ first: Date | string | null }>(
      `SELECT MIN("applied_at") AS "first" FROM "schema_migration"`,
      [],
    );
    return row?.first ? new Date(row.first) : null;
  }

  async soldFor(tx: Sql, reference: string): Promise<SoldByVariant> {
    const rows = await tx.query<{
      variant_id: string;
      location: Location;
      sold: string;
    }>(
      `SELECT "variant_id", "location", -SUM("quantity") AS "sold" FROM "stock_movement"
        WHERE "reference" = $1 AND "type" IN ('sale', 'return') GROUP BY "variant_id", "location"`,
      [reference],
    );
    const sold = new Map<string, Record<Location, number>>();
    for (const r of rows) {
      const v = sold.get(r.variant_id) ?? { shop: 0, storeroom: 0 };
      v[r.location] = Number(r.sold);
      sold.set(r.variant_id, v);
    }
    return sold;
  }

  /** Books inside an existing transaction (event handlers run inside their inbox transaction). */
  async bookIn(
    tx: Sql,
    requests: MovementRequest[],
    staffUserId: string | null,
  ): Promise<BookedMovement[]> {
    const byVariant = new Map<string, MovementRequest[]>();
    for (const r of requests) {
      byVariant.set(r.variantId, [...(byVariant.get(r.variantId) ?? []), r]);
    }
    const booked: BookedMovement[] = [];
    // Fixed lock order: concurrent bookings of several variants cannot deadlock.
    for (const variantId of [...byVariant.keys()].sort()) {
      const reqs = byVariant.get(variantId)!;
      const before = await this.lock(tx, variantId, reqs[0]!.sku);
      const result = applyMovements(before, reqs);
      for (const m of result.movements) {
        await tx.query(
          `INSERT INTO "stock_movement" ("variant_id", "location", "type", "reason", "quantity", "on_hand_after",
             "unit_cost", "reference", "comment", "staff_user_id")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            m.variantId,
            m.location,
            m.type,
            m.reason,
            m.quantity,
            m.onHandAfter,
            m.unitCost,
            m.reference,
            m.comment,
            staffUserId,
          ],
        );
      }
      if (result.movements.length === 0) continue;
      for (const [loc, onHand] of Object.entries(result.after.onHand)) {
        await tx.query(
          `UPDATE "stock_level" SET "on_hand" = $3, "updated_at" = now() WHERE "variant_id" = $1 AND "location" = $2`,
          [variantId, loc, onHand],
        );
      }
      const online = reqs.reduce((n, r) => n + (r.online ? -(r.quantity ?? 0) : 0), 0);
      const [{ revision, online_sold } = { revision: '0', online_sold: '0' }] = await tx.query<{
        revision: string;
        online_sold: string;
      }>(
        `UPDATE "variant" SET "sku" = $2, "average_cost" = $3, "last_cost" = $4,
           "online_sold" = "online_sold" + $5, "revision" = "revision" + 1, "updated_at" = now()
         WHERE "variant_id" = $1 RETURNING "revision", "online_sold"`,
        [variantId, result.after.sku, result.after.averageCost, result.after.lastCost, online],
      );
      const schema = this.env.DB_SCHEMA;
      await enqueue(
        tx,
        createEvent('inventory.stock.changed', 'inventory', {
          sku: result.after.sku,
          variantId,
          revision: Number(revision),
          reason: changeReason(result.movements[0]!.type),
          onHand: Object.entries(result.after.onHand).map(([l, quantity]) => ({
            location: l as Location,
            quantity,
          })),
          onlineSold: Number(online_sold),
        }),
        schema,
      );
      if (result.reorder) {
        await enqueue(
          tx,
          createEvent('inventory.reorder.required', 'inventory', {
            sku: result.after.sku,
            variantId,
            onHand: total(result.after),
            minimum: result.after.minStock!,
          }),
          schema,
        );
      }
      booked.push(...result.movements);
    }
    return booked;
  }

  /** Staff bookings wait while a full stocktake counts (spec 5.6); sales events do not. */
  async assertNoFullStocktake(tx: Sql): Promise<void> {
    // Shared: bookings run side by side; opening a full stocktake waits for them and they
    // wait for it (a row lock would find no row to lock while none is open).
    await this.stocktakeGate(tx, 'shared');
    const open = await tx.query(
      `SELECT 1 FROM "stocktake" WHERE "status" = 'open' AND "kind" = 'full' FOR SHARE`,
    );
    if (open.length > 0) {
      throw new ConflictException(
        'a full stocktake is open: bookings are blocked until it is closed',
      );
    }
  }

  /** Locks the variant (creating it if new) and returns its stock: the stocktake counts. */
  /** Serializes opening a full stocktake against bookings and other stocktakes. */
  async stocktakeGate(tx: Sql, mode: 'shared' | 'exclusive'): Promise<void> {
    const fn = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
    await tx.query(`SELECT ${fn}(hashtext($1))`, [`zero7-stocktake:${this.env.DB_SCHEMA}`]);
  }

  lockVariant(tx: Sql, variantId: string, sku: string): Promise<VariantState> {
    return this.lock(tx, variantId, sku);
  }

  private async lock(tx: Sql, variantId: string, sku: string): Promise<VariantState> {
    await tx.query(
      `INSERT INTO "variant" ("variant_id", "sku") VALUES ($1, $2) ON CONFLICT ("variant_id") DO NOTHING`,
      [variantId, sku],
    );
    const [v] = await tx.query<VariantRow>(
      `SELECT * FROM "variant" WHERE "variant_id" = $1 FOR UPDATE`,
      [variantId],
    );
    await tx.query(
      `INSERT INTO "stock_level" ("variant_id", "location") VALUES ($1, 'shop'), ($1, 'storeroom') ON CONFLICT DO NOTHING`,
      [variantId],
    );
    const levels = await tx.query<{ location: Location; on_hand: number }>(
      `SELECT "location", "on_hand" FROM "stock_level" WHERE "variant_id" = $1`,
      [variantId],
    );
    const onHand = { shop: 0, storeroom: 0 };
    for (const l of levels) onHand[l.location] = l.on_hand;
    return {
      variantId,
      sku: v!.sku,
      onHand,
      averageCost: v!.average_cost,
      lastCost: v!.last_cost,
      minStock: v!.min_stock,
    };
  }

  async setVariant(
    variantId: string,
    sku: string,
    settings: { minStock?: number | null; supplier?: string | null },
  ): Promise<void> {
    await this.db.transaction((tx) => this.setVariantIn(tx, variantId, sku, settings));
  }

  private async setVariantIn(
    tx: Sql,
    variantId: string,
    sku: string,
    settings: { minStock?: number | null; supplier?: string | null },
  ): Promise<void> {
    await this.lock(tx, variantId, sku);
    await tx.query(
      `UPDATE "variant" SET "sku" = $2,
           "min_stock" = CASE WHEN $3::boolean THEN $4 ELSE "min_stock" END,
           "supplier" = CASE WHEN $5::boolean THEN $6 ELSE "supplier" END,
           "updated_at" = now()
         WHERE "variant_id" = $1`,
      [
        variantId,
        sku,
        settings.minStock !== undefined,
        settings.minStock ?? null,
        settings.supplier !== undefined,
        settings.supplier ?? null,
      ],
    );
  }

  async stock(variantId: string): Promise<StockView | null> {
    const rows = await this.views(`WHERE v."variant_id" = $1`, [variantId]);
    return rows[0] ?? null;
  }

  /** Variants below their minimum (E9). */
  reorderList(): Promise<StockView[]> {
    // Complete (no row limit): a work list must not hide a variant; bounded by the catalogue.
    return this.views(
      `WHERE v."min_stock" IS NOT NULL AND v."min_stock" >
        COALESCE((SELECT SUM(n."on_hand") FROM "stock_level" n WHERE n."variant_id" = v."variant_id"), 0)`,
      [],
    );
  }

  /** Received quantities per variant of the goods receipt with this reference (labels, spec 5.2). */
  receiptLines(reference: string): Promise<{ variantId: string; sku: string; quantity: number }[]> {
    return this.db.transaction((tx) =>
      tx.query<{ variantId: string; sku: string; quantity: number }>(
        `SELECT m."variant_id" AS "variantId", v."sku", SUM(m."quantity")::int AS "quantity"
           FROM "stock_movement" m JOIN "variant" v ON v."variant_id" = m."variant_id"
          WHERE m."type" = 'receipt' AND m."reference" = $1
          GROUP BY m."variant_id", v."sku" ORDER BY MIN(m."id")`,
        [reference],
      ),
    );
  }

  /** Variants with negative stock at a location (E10: clarification list). */
  clarificationList(): Promise<StockView[]> {
    return this.views(
      `WHERE EXISTS (SELECT 1 FROM "stock_level" n WHERE n."variant_id" = v."variant_id" AND n."on_hand" < 0)`,
      [],
    );
  }

  private async views(where: string, params: unknown[]): Promise<StockView[]> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.query<VariantRow & { shop: number; storeroom: number }>(
        `SELECT v.*,
           COALESCE((SELECT "on_hand" FROM "stock_level" s WHERE s."variant_id" = v."variant_id" AND s."location" = 'shop'), 0) AS "shop",
           COALESCE((SELECT "on_hand" FROM "stock_level" s WHERE s."variant_id" = v."variant_id" AND s."location" = 'storeroom'), 0) AS "storeroom"
         FROM "variant" v ${where} ORDER BY v."sku", v."variant_id"`,
        params,
      );
      return rows.map((r) => ({
        variantId: r.variant_id,
        sku: r.sku,
        onHand: { shop: r.shop, storeroom: r.storeroom },
        total: r.shop + r.storeroom,
        minStock: r.min_stock,
        supplier: r.supplier,
        averageCost: r.average_cost,
        lastCost: r.last_cost,
      }));
    });
  }
}
