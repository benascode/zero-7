import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Db, Sql } from '@zero7/service-kit';
import { InventoryService } from './inventory.service.js';
import type { Location, MovementRequest } from './stock.js';
import { DB } from './tokens.js';

export type StocktakeKind = 'partial' | 'full';

export interface StocktakeScope {
  /** Partial stocktake: the variants of the area (resolved by the client from category or brand). */
  variants?: { variantId: string; sku: string }[];
  /** Only this location; both if omitted (a full stocktake always counts both). */
  location?: Location;
}

export interface CountInput {
  variantId: string;
  sku: string;
  location: Location;
  /** Overwrites the count. */
  counted?: number;
  /** Adds to the count (a scan adds 1). */
  add?: number;
}

export interface DifferenceLine {
  variantId: string;
  sku: string;
  location: Location;
  expected: number | null;
  counted: number | null;
  difference: number | null;
  /** Average purchase price in Rappen; null if none is known (marked in the list). */
  averageCost: number | null;
  /** difference × average purchase price, Rappen. */
  value: number | null;
}

export interface StocktakeHead {
  id: string;
  reference: string;
  kind: StocktakeKind;
  status: 'open' | 'closed' | 'cancelled';
  openedAt: string;
  closedAt: string | null;
}

export interface Stocktake extends StocktakeHead {
  lines: DifferenceLine[];
}

interface ItemRow {
  variant_id: string;
  sku: string;
  location: Location;
  counted: number | null;
  expected: number | null;
  average_cost: number | null;
}

const LOCATIONS: Location[] = ['shop', 'storeroom'];

const HEAD = `SELECT "id", "reference", "kind", "status",
  to_char("opened_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "openedAt",
  to_char("closed_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "closedAt"
  FROM "stocktake"`;

/**
 * Stocktakes (specification phase 2, 5.6). Each count records the stock expected at that
 * moment; closing books counted − expected on top of the current stock, so sales and
 * bookings during the count are netted. A full stocktake blocks staff bookings.
 */
@Injectable()
export class StocktakeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly inventory: InventoryService,
  ) {}

  open(
    kind: StocktakeKind,
    reference: string,
    scope: StocktakeScope,
    staffUserId: string | null,
  ): Promise<Stocktake> {
    return this.db.transaction(async (tx) => {
      // One open count per variant and location: two would book the same difference twice.
      await this.inventory.stocktakeGate(tx, kind === 'full' ? 'exclusive' : 'shared');
      const [busy] = await tx.query<{ kind: string }>(
        `SELECT "kind" FROM "stocktake" WHERE "status" = 'open' ORDER BY "kind" = 'full' DESC LIMIT 1`,
      );
      if (busy?.kind === 'full') throw new ConflictException('a full stocktake is already open');
      if (busy && kind === 'full') {
        throw new ConflictException('close the open stocktakes before a full stocktake');
      }
      const id = randomUUID();
      try {
        await tx.query(
          `INSERT INTO "stocktake" ("id", "reference", "kind", "opened_by") VALUES ($1, $2, $3, $4)`,
          [id, reference, kind, staffUserId],
        );
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new ConflictException('a full stocktake is already open');
        }
        throw err;
      }
      const locations = kind === 'full' || !scope.location ? LOCATIONS : [scope.location];
      if (kind === 'full') {
        await tx.query(
          `INSERT INTO "stocktake_item" ("stocktake_id", "variant_id", "location", "sku")
           SELECT $1, v."variant_id", l."location", v."sku" FROM "variant" v
            CROSS JOIN unnest($2::text[]) AS l("location")`,
          [id, locations],
        );
      } else {
        const variants = [...(scope.variants ?? [])].sort((a, b) =>
          a.variantId.localeCompare(b.variantId),
        );
        for (const v of variants) {
          await this.inventory.lockVariant(tx, v.variantId, v.sku);
          for (const location of locations) {
            await this.assertNotCountedElsewhere(tx, id, v.variantId, location);
            await tx.query(
              `INSERT INTO "stocktake_item" ("stocktake_id", "variant_id", "location", "sku")
               VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
              [id, v.variantId, location, v.sku],
            );
          }
        }
      }
      return this.load(tx, id);
    });
  }

  /** Counts of several people at the same time; a variant outside the scope is added. */
  count(id: string, items: CountInput[], staffUserId: string | null): Promise<Stocktake> {
    return this.db.transaction(async (tx) => {
      await this.openStocktake(tx, id);
      // Fixed order: concurrent counts of the same variants cannot deadlock.
      const sorted = [...items].sort((a, b) =>
        `${a.variantId}/${a.location}`.localeCompare(`${b.variantId}/${b.location}`),
      );
      for (const item of sorted) {
        const state = await this.inventory.lockVariant(tx, item.variantId, item.sku);
        await this.assertNotCountedElsewhere(tx, id, item.variantId, item.location);
        const expected = state.onHand[item.location];
        await tx.query(
          `INSERT INTO "stocktake_item" ("stocktake_id", "variant_id", "location", "sku", "counted", "expected",
             "counted_by", "counted_at")
           VALUES ($1, $2, $3, $4, GREATEST(0, COALESCE($5::int, $6::int)), $7, $8, now())
           ON CONFLICT ("stocktake_id", "variant_id", "location") DO UPDATE SET
             "counted" = GREATEST(0, COALESCE($5::int, COALESCE("stocktake_item"."counted", 0) + $6::int)),
             -- The first count fixes the expected stock; an overwrite counts anew.
             "expected" = CASE WHEN $5::int IS NOT NULL OR "stocktake_item"."expected" IS NULL
                          THEN EXCLUDED."expected" ELSE "stocktake_item"."expected" END,
             "counted_by" = EXCLUDED."counted_by", "counted_at" = now()`,
          [
            id,
            item.variantId,
            item.location,
            item.sku,
            item.counted ?? null,
            item.add ?? 0,
            expected,
            staffUserId,
          ],
        );
      }
      return this.load(tx, id);
    });
  }

  get(id: string): Promise<Stocktake> {
    return this.db.transaction((tx) => this.load(tx, id));
  }

  /**
   * Books the differences as stocktake movements. Uncounted variants of the scope are set
   * to 0 (`zero`) or left as they are (`keep`).
   */
  close(id: string, uncounted: 'zero' | 'keep', staffUserId: string | null): Promise<Stocktake> {
    return this.db.transaction(async (tx) => {
      const { reference, kind } = await this.openStocktake(tx, id, true);
      // A partial stocktake books like staff: not while a full stocktake counts.
      if (kind !== 'full') await this.inventory.assertNoFullStocktake(tx);
      const items = await tx.query<ItemRow>(
        `SELECT "variant_id", "sku", "location", "counted", "expected", NULL AS "average_cost"
           FROM "stocktake_item" WHERE "stocktake_id" = $1 ORDER BY "variant_id", "location"`,
        [id],
      );
      const requests: MovementRequest[] = [];
      for (const i of items) {
        if (i.counted === null && uncounted === 'keep') continue;
        const now = (await this.inventory.lockVariant(tx, i.variant_id, i.sku)).onHand[i.location];
        if (i.counted === null) {
          // Set to 0: the list shows it like a count of 0 against the stock it had.
          await tx.query(
            `UPDATE "stocktake_item" SET "counted" = 0, "expected" = $4
              WHERE "stocktake_id" = $1 AND "variant_id" = $2 AND "location" = $3`,
            [id, i.variant_id, i.location, now],
          );
        }
        const target = i.counted === null ? 0 : now + (i.counted - (i.expected ?? now));
        if (target === now) continue;
        requests.push({
          variantId: i.variant_id,
          sku: i.sku,
          location: i.location,
          type: 'stocktake',
          // The netted difference, also when sales after the count leave less than nothing.
          quantity: target - now,
          reference,
        });
      }
      if (requests.length > 0) await this.inventory.bookIn(tx, requests, staffUserId);
      await tx.query(
        `UPDATE "stocktake_item" i SET "closing_cost" = v."average_cost"
           FROM "variant" v WHERE v."variant_id" = i."variant_id" AND i."stocktake_id" = $1`,
        [id],
      );
      await tx.query(
        `UPDATE "stocktake" SET "status" = 'closed', "closed_by" = $2, "closed_at" = now() WHERE "id" = $1`,
        [id, staffUserId],
      );
      return this.load(tx, id);
    });
  }

  cancel(id: string, staffUserId: string | null): Promise<Stocktake> {
    return this.db.transaction(async (tx) => {
      await this.openStocktake(tx, id, true);
      await tx.query(
        `UPDATE "stocktake" SET "status" = 'cancelled', "closed_by" = $2, "closed_at" = now() WHERE "id" = $1`,
        [id, staffUserId],
      );
      return this.load(tx, id);
    });
  }

  /** Refuses a variant and location that another open stocktake counts (variant locked). */
  private async assertNotCountedElsewhere(
    tx: Sql,
    id: string,
    variantId: string,
    location: string,
  ): Promise<void> {
    const [other] = await tx.query<{ reference: string }>(
      `SELECT s."reference" FROM "stocktake_item" i JOIN "stocktake" s ON s."id" = i."stocktake_id"
        WHERE s."status" = 'open' AND s."id" <> $1 AND i."variant_id" = $2 AND i."location" = $3
        LIMIT 1`,
      [id, variantId, location],
    );
    if (other) {
      throw new ConflictException('the article is already counted in another open stocktake');
    }
  }

  private async openStocktake(tx: Sql, id: string, exclusive = false) {
    const [row] = await tx.query<{ reference: string; status: string; kind: string }>(
      `SELECT "reference", "status", "kind" FROM "stocktake" WHERE "id" = $1 ${exclusive ? 'FOR UPDATE' : 'FOR SHARE'}`,
      [id],
    );
    if (!row) throw new NotFoundException('stocktake not found');
    if (row.status !== 'open') throw new ConflictException('stocktake is not open');
    return row;
  }

  /** The latest stocktakes, open ones first (without lines). */
  list(): Promise<StocktakeHead[]> {
    return this.db.transaction((tx) =>
      tx.query<StocktakeHead>(
        `${HEAD} ORDER BY ("status" = 'open') DESC, "opened_at" DESC LIMIT 50`,
        [],
      ),
    );
  }

  private async load(tx: Sql, id: string): Promise<Stocktake> {
    const [head] = await tx.query<StocktakeHead>(`${HEAD} WHERE "id" = $1`, [id]);
    if (!head) throw new NotFoundException('stocktake not found');
    // Closed stocktakes keep the average purchase price of their closing (none stays none).
    const rows = await tx.query<ItemRow>(
      `SELECT i."variant_id", i."sku", i."location", i."counted", i."expected",
              CASE WHEN $2 THEN i."closing_cost" ELSE v."average_cost" END AS "average_cost"
         FROM "stocktake_item" i LEFT JOIN "variant" v ON v."variant_id" = i."variant_id"
        WHERE i."stocktake_id" = $1 ORDER BY i."sku", i."variant_id", i."location"`,
      [id, head.status === 'closed'],
    );
    return { ...head, lines: rows.map(differenceLine) };
  }
}

export function differenceLine(r: ItemRow): DifferenceLine {
  const difference = r.counted === null ? null : r.counted - (r.expected ?? 0);
  return {
    variantId: r.variant_id,
    sku: r.sku,
    location: r.location,
    expected: r.expected,
    counted: r.counted,
    difference,
    averageCost: r.average_cost,
    value: difference === null || r.average_cost === null ? null : difference * r.average_cost,
  };
}
