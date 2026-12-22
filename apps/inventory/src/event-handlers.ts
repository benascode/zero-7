import type { Envelope } from '@zero7/contracts';
import type { Location, MovementRequest } from './stock.js';

/** Units sold per location for one order and variant, from the stock journal. */
export type SoldByVariant = ReadonlyMap<string, Readonly<Record<Location, number>>>;

/**
 * Stock movements caused by events of other services (ADR-0008):
 * - online order placed: sale at the locations commerce allocated, the rest at the
 *   online sales location,
 * - items added to a placed order: the same, with the allocations of the added units,
 * - online order cancelled: return to the locations the sale was booked at (sold),
 *   the rest to the online sales location,
 * - till receipt: sale at the receipt's location.
 * Orders of the commerce channel "pos" are ignored: the till books through pos.receipt.completed.
 */
export function movementsFor(
  event: Envelope,
  onlineLocation: Location,
  sold: SoldByVariant = new Map(),
): MovementRequest[] {
  switch (event.type) {
    case 'commerce.order.placed': {
      const d = event.data as Envelope<'commerce.order.placed'>['data'];
      if (d.channel === 'pos') return [];
      return onlineSales(d.orderCode, d.lines, onlineLocation);
    }
    case 'commerce.order.modified': {
      const d = event.data as Envelope<'commerce.order.modified'>['data'];
      return onlineSales(d.orderCode, d.lines, onlineLocation);
    }
    case 'commerce.order.cancelled': {
      const d = event.data as Envelope<'commerce.order.cancelled'>['data'];
      const other: Location = onlineLocation === 'shop' ? 'storeroom' : 'shop';
      return d.lines.flatMap((l) => {
        const left = new Map(Object.entries(sold.get(l.variantId) ?? {}));
        let rest = l.quantity;
        const back: MovementRequest[] = [];
        for (const location of [onlineLocation, other]) {
          const q = Math.min(rest, Math.max(0, left.get(location) ?? 0));
          if (q > 0) {
            back.push(returnOf(l, location, q, d.orderCode));
            rest -= q;
          }
        }
        if (rest > 0) back.push(returnOf(l, onlineLocation, rest, d.orderCode));
        return back;
      });
    }
    case 'pos.receipt.completed': {
      const d = event.data as Envelope<'pos.receipt.completed'>['data'];
      return d.lines.map((l) => ({
        variantId: l.variantId,
        sku: l.sku,
        location: d.location,
        type: 'sale',
        quantity: -l.quantity,
        reference: d.receiptNumber,
      }));
    }
    case 'pos.receipt.refunded': {
      // Storno or return: the units come back where the till sells from.
      const d = event.data as Envelope<'pos.receipt.refunded'>['data'];
      // The SKU is the one on the original receipt: it must not replace today's.
      return d.lines.map((l) => ({
        ...returnOf(l, d.location, l.quantity, d.receiptNumber),
        historicalSku: true,
      }));
    }
    default:
      return [];
  }
}

/**
 * How long a cancellation waits for the sale of its order. Within this time a missing
 * sale means its event is still on the way; later the order is older than the inventory
 * service (cutover) and the units go back to the online sales location.
 */
export const CANCELLATION_WAIT_MS = 10 * 60_000;
/**
 * Longest wait for the sale of an order placed after the cutover. Orders the old commerce
 * version placed while the release rolled out never get one; after this they are booked
 * like orders from before the cutover.
 */
export const SALE_MAX_WAIT_MS = 24 * 60 * 60_000;

export type CancelledLine = Envelope<'commerce.order.cancelled'>['data']['lines'][number];

/** True while some cancelled units have no booked sale of the order (net of earlier returns). */
export function saleMissing(data: { lines: CancelledLine[] }, sold: SoldByVariant): boolean {
  return data.lines.some((l) => {
    const s = sold.get(l.variantId);
    return (s ? s.shop + s.storeroom : 0) < l.quantity;
  });
}

/**
 * Whether a cancellation whose sale is missing waits for it. With the order's placing time:
 * an order placed after the cutover (this service's first migration) has a sale on the
 * way, waited for up to SALE_MAX_WAIT_MS (an outage of the event bus); an older one never
 * will. Events without it fall back to waiting CANCELLATION_WAIT_MS.
 */
export function deferCancellation(
  occurredAt: string,
  now: Date,
  placedAt?: string,
  cutover?: Date | null,
): boolean {
  if (placedAt !== undefined) {
    return (
      !!cutover &&
      Date.parse(placedAt) >= cutover.getTime() &&
      now.getTime() - Date.parse(occurredAt) < SALE_MAX_WAIT_MS
    );
  }
  return now.getTime() - Date.parse(occurredAt) < CANCELLATION_WAIT_MS;
}

/**
 * Sales at the locations commerce allocated, the rest at the online sales location.
 * Marked online: they count towards the variant's online total (onlineSold).
 */
function onlineSales(
  orderCode: string,
  lines: {
    variantId: string;
    sku: string;
    quantity: number;
    locations?: { location: Location; quantity: number }[];
  }[],
  onlineLocation: Location,
): MovementRequest[] {
  return lines.flatMap((l) => {
    const split = l.locations ?? [];
    const rest = l.quantity - split.reduce((n, s) => n + s.quantity, 0);
    return [...split, ...(rest > 0 ? [{ location: onlineLocation, quantity: rest }] : [])]
      .filter((s) => s.quantity > 0)
      .map((s) => ({
        variantId: l.variantId,
        sku: l.sku,
        location: s.location,
        type: 'sale' as const,
        quantity: -s.quantity,
        reference: orderCode,
        online: true,
      }));
  });
}

function returnOf(
  line: { variantId: string; sku: string },
  location: Location,
  quantity: number,
  reference: string,
): MovementRequest {
  return {
    variantId: line.variantId,
    sku: line.sku,
    location,
    type: 'return',
    quantity,
    reference,
  };
}
