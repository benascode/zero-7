import { rappen, type Rappen } from './money.js';

/**
 * Moving average purchase price after a goods receipt (specification phase 2, section 5.3).
 * Amounts in Rappen excluding VAT.
 *
 * - Without a previous average or with stock ≤ 0 the new purchase price applies.
 * - Otherwise the weighted mean, rounded half-up to whole Rappen.
 */
export function movingAverageCost(
  stockBefore: number,
  averageBefore: Rappen | null,
  receivedQuantity: number,
  unitCost: Rappen,
): Rappen {
  if (!Number.isSafeInteger(stockBefore)) {
    throw new RangeError(`Stock must be an integer, got: ${stockBefore}`);
  }
  if (!Number.isSafeInteger(receivedQuantity) || receivedQuantity <= 0) {
    throw new RangeError(`Received quantity must be a positive integer: ${receivedQuantity}`);
  }
  if (unitCost < 0) {
    throw new RangeError(`Purchase price must not be negative: ${unitCost}`);
  }
  if (averageBefore === null || stockBefore <= 0) {
    return unitCost;
  }
  const total = stockBefore * averageBefore + receivedQuantity * unitCost;
  return rappen(Math.round(total / (stockBefore + receivedQuantity)));
}

/** Stock value of a variant: stock × average purchase price. Negative stock counts as 0. */
export function stockValue(stockOnHand: number, averageCost: Rappen | null): Rappen | null {
  if (averageCost === null) return null;
  return rappen(Math.max(stockOnHand, 0) * averageCost);
}
