import { movingAverageCost, rappen, type Rappen } from '@zero7/shared';
import { z } from 'zod';

const locations = ['shop', 'storeroom'] as const;
export type Location = (typeof locations)[number];
export const location = z.enum(locations);

export const correctionReasons = ['damage', 'theft', 'sample', 'miscount', 'other'] as const;
type CorrectionReason = (typeof correctionReasons)[number];

export type MovementType =
  | 'opening'
  | 'receipt'
  | 'transfer-out'
  | 'transfer-in'
  | 'correction'
  | 'stocktake'
  | 'sale'
  | 'return';

/**
 * A requested booking. `countedTo` (stocktake) is resolved against the current stock; a
 * stocktake with `quantity` books that signed difference (closing of a stocktake).
 */
export interface MovementRequest {
  variantId: string;
  sku: string;
  location: Location;
  type: MovementType;
  quantity?: number;
  countedTo?: number;
  unitCost?: number;
  reason?: CorrectionReason;
  reference?: string;
  comment?: string;
  /** A sale of an online order: counts towards the variant's onlineSold total. */
  online?: boolean;
  /** The SKU is from an old document (a return): only for variants not known yet. */
  historicalSku?: boolean;
}

export interface VariantState {
  variantId: string;
  sku: string;
  onHand: Record<Location, number>;
  averageCost: number | null;
  lastCost: number | null;
  minStock: number | null;
}

export interface BookedMovement extends Required<
  Pick<MovementRequest, 'variantId' | 'location' | 'type'>
> {
  quantity: number;
  onHandAfter: number;
  unitCost: number | null;
  reason: CorrectionReason | null;
  reference: string | null;
  comment: string | null;
}

export interface BookingResult {
  movements: BookedMovement[];
  after: VariantState;
  reorder: boolean;
}

export class BookingError extends Error {}

export const total = (s: Pick<VariantState, 'onHand'>): number =>
  s.onHand.shop + s.onHand.storeroom;

/**
 * Applies the movements of one variant to its current state. Pure, so the rules
 * are tested without a database:
 * - quantities are whole numbers and never 0; stock may go negative (E10: selling at
 *   stock 0 is allowed and lands on the clarification list),
 * - receipts and opening stock with a unit cost update the moving average and the last
 *   cost (E7),
 * - a stocktake books the difference to the counted quantity,
 * - reorder fires once when the total drops below the minimum (E9).
 */
export function applyMovements(before: VariantState, requests: MovementRequest[]): BookingResult {
  const after: VariantState = { ...before, onHand: { ...before.onHand } };
  const movements: BookedMovement[] = [];
  for (const r of requests) {
    if (r.variantId !== before.variantId) {
      throw new BookingError(`movement for ${r.variantId} booked on ${before.variantId}`);
    }
    let quantity: number;
    if (r.type === 'stocktake' && r.countedTo === undefined && r.quantity !== undefined) {
      // A closing stocktake books its netted difference; the stock may stay below 0
      // (sales after the count), which the clarification list shows.
      quantity = r.quantity;
      if (!Number.isSafeInteger(quantity) || quantity === 0) {
        throw new BookingError('quantity must be a whole number other than 0');
      }
    } else if (r.type === 'stocktake') {
      if (r.countedTo === undefined || !Number.isSafeInteger(r.countedTo) || r.countedTo < 0) {
        throw new BookingError('counted quantity must be a whole number ≥ 0');
      }
      quantity = r.countedTo - after.onHand[r.location];
      if (quantity === 0) continue;
    } else {
      quantity = r.quantity ?? 0;
      if (!Number.isSafeInteger(quantity) || quantity === 0) {
        throw new BookingError('quantity must be a whole number other than 0');
      }
      const incoming = ['opening', 'receipt', 'transfer-in', 'return'].includes(r.type);
      const outgoing = ['transfer-out', 'sale'].includes(r.type);
      if ((incoming && quantity < 0) || (outgoing && quantity > 0)) {
        throw new BookingError(`wrong sign for ${r.type}`);
      }
    }
    if (r.type === 'correction') {
      if (!r.reason) throw new BookingError('a correction needs a reason');
      if (r.reason === 'other' && !r.comment?.trim()) {
        throw new BookingError('reason "other" needs a comment');
      }
    }
    let unitCost: number | null = null;
    if (r.unitCost !== undefined) {
      if (r.type !== 'receipt' && r.type !== 'opening') {
        throw new BookingError('a unit cost belongs to a receipt');
      }
      unitCost = rappen(r.unitCost);
      after.averageCost = movingAverageCost(
        total(after),
        after.averageCost === null ? null : rappen(after.averageCost),
        quantity,
        unitCost as Rappen,
      );
      after.lastCost = unitCost;
    }
    after.onHand[r.location] += quantity;
    movements.push({
      variantId: r.variantId,
      location: r.location,
      type: r.type,
      quantity,
      onHandAfter: after.onHand[r.location],
      unitCost,
      reason: r.type === 'correction' ? (r.reason ?? null) : null,
      reference: r.reference ?? null,
      comment: r.comment?.trim() || null,
    });
    if (r.sku && !r.historicalSku) after.sku = r.sku;
  }
  const min = before.minStock;
  const reorder = min !== null && total(before) >= min && total(after) < min;
  return { movements, after, reorder };
}

/** Reason in the stock.changed event for a movement type. */
export function changeReason(
  type: MovementType,
): 'sale' | 'return' | 'receipt' | 'transfer' | 'stocktake' | 'correction' {
  switch (type) {
    case 'transfer-in':
    case 'transfer-out':
      return 'transfer';
    // Opening stock sets a counted starting quantity, like a stocktake.
    case 'opening':
      return 'stocktake';
    default:
      return type;
  }
}
