import type { Envelope } from '@zero7/contracts';
import type { Sql } from '@zero7/messaging';

/** Vendure stock location id per inventory location. */
export type LocationIds = Record<'shop' | 'storeroom', string | number>;

/**
 * Mirrors the inventory service's stock into Vendure (ADR-0008). Inventory is the
 * source of truth for stock on hand and has already booked open orders as sales.
 * Vendure subtracts its allocations from stockOnHand to get the saleable stock and
 * books a sale again on fulfilment; setting stockOnHand = inventory + allocated keeps
 * the saleable stock equal to the inventory stock before and after fulfilment.
 * Units of online orders that Vendure allocated but inventory has not booked yet
 * (placed total minus onlineSold) are withheld, else they would count twice as saleable.
 * Returns false if the snapshot is outdated or the variant unknown (deleted meanwhile).
 */
export async function applyStockChanged(
  tx: Sql,
  event: Envelope<'inventory.stock.changed'>,
  locations: LocationIds,
  schema: string,
): Promise<boolean> {
  const quoted = schema.replaceAll('"', '""');
  // Only a newer revision passes; redelivered or overtaken snapshots change nothing.
  const newer = await tx.query(
    `INSERT INTO "${quoted}"."zero7_stock_revision" ("productVariantId", "revision")
     SELECT $1::int, $2::bigint
      WHERE EXISTS (SELECT 1 FROM "${quoted}"."product_variant" WHERE "id" = $1::int)
     ON CONFLICT ("productVariantId") DO UPDATE SET "revision" = EXCLUDED."revision"
      WHERE "zero7_stock_revision"."revision" < EXCLUDED."revision"
     RETURNING 1`,
    [event.data.variantId, event.data.revision],
  );
  if (newer.length === 0) {
    return false;
  }
  // Lock the variant's stock rows first: an order allocating this variant holds them until
  // it commits, so the placed total read afterwards always matches the allocations.
  const held = await tx.query<{ stockLocationId: number | string; stockAllocated: number }>(
    `SELECT "stockLocationId", "stockAllocated" FROM "${quoted}"."stock_level"
      WHERE "productVariantId" = $1::int FOR UPDATE`,
    [event.data.variantId],
  );
  const allocated = { shop: 0, storeroom: 0 };
  for (const h of held) {
    if (String(h.stockLocationId) === String(locations.shop))
      allocated.shop = Number(h.stockAllocated);
    if (String(h.stockLocationId) === String(locations.storeroom)) {
      allocated.storeroom = Number(h.stockAllocated);
    }
  }
  const [placed] = await tx.query<{ units: string }>(
    `SELECT "units" FROM "${quoted}"."zero7_stock_placed" WHERE "productVariantId" = $1::int`,
    [event.data.variantId],
  );
  const pending =
    event.data.onlineSold === undefined
      ? 0
      : Math.max(0, Number(placed?.units ?? 0) - event.data.onlineSold);
  for (const level of withhold(event.data.onHand, pending, allocated)) {
    const locationId = level.location === 'shop' ? locations.shop : locations.storeroom;
    // One atomic upsert (unique index on variant + location); allocations stay as they are.
    await tx.query(
      `INSERT INTO "${quoted}"."stock_level" ("productVariantId", "stockLocationId", "stockOnHand", "stockAllocated")
       VALUES ($1::int, $2::int, $3::int, 0)
       ON CONFLICT ("productVariantId", "stockLocationId")
       DO UPDATE SET "stockOnHand" = EXCLUDED."stockOnHand" + "stock_level"."stockAllocated", "updatedAt" = now()`,
      [event.data.variantId, locationId, level.quantity],
    );
  }
  return true;
}

/**
 * Takes `pending` units off the levels. Units not booked yet are among Vendure's current
 * allocations, so they come off where Vendure allocated them first (up to its allocated
 * quantity there); the rest where the most is free, beyond the stock off the first location.
 */
export function withhold<T extends { location: 'shop' | 'storeroom'; quantity: number }>(
  levels: T[],
  pending: number,
  allocated: Record<'shop' | 'storeroom', number> = { shop: 0, storeroom: 0 },
): T[] {
  const out = levels.map((l) => ({ ...l }));
  let rest = pending;
  for (const l of out) {
    const take = Math.min(rest, Math.max(0, allocated[l.location]), Math.max(0, l.quantity));
    l.quantity -= take;
    rest -= take;
  }
  for (const l of [...out].sort((a, b) => b.quantity - a.quantity)) {
    const take = Math.min(rest, Math.max(0, l.quantity));
    l.quantity -= take;
    rest -= take;
  }
  if (rest > 0 && out[0]) out[0].quantity -= rest;
  return out;
}

/** Adds allocated online-order units to the variant's placed total (order transaction). */
export async function addPlaced(
  tx: Sql,
  lines: { variantId: string; quantity: number }[],
  schema: string,
): Promise<void> {
  const quoted = schema.replaceAll('"', '""');
  for (const l of lines) {
    await tx.query(
      `INSERT INTO "${quoted}"."zero7_stock_placed" ("productVariantId", "units") VALUES ($1::int, $2)
       ON CONFLICT ("productVariantId") DO UPDATE SET "units" = "zero7_stock_placed"."units" + EXCLUDED."units"`,
      [l.variantId, l.quantity],
    );
  }
}
