import {
  MultiChannelStockLocationStrategy,
  type OrderLine,
  type RequestContext,
  type StockLocation,
} from '@vendure/core';

/** A location and how many units it takes. */
export interface Share<L> {
  location: L;
  quantity: number;
}

/** Caps the shares so that together they never exceed the ordered quantity. */
export function capShares<L>(shares: Share<L>[], quantity: number): Share<L>[] {
  let left = quantity;
  const capped: Share<L>[] = [];
  for (const s of shares) {
    const q = Math.min(s.quantity, left);
    if (q > 0) capped.push({ ...s, quantity: q });
    left -= q;
  }
  return capped;
}

/**
 * Vendure's MultiChannelStockLocationStrategy (3.8.3, unchanged in 3.9.0) allocates min(ordered, available)
 * at every location instead of the remaining quantity: 4 ordered with 2 + 3 in stock
 * allocates 5. Online orders take stock from both locations (spec E11), so the split
 * matters for the inventory service; this caps it to the ordered quantity.
 */
export class CappedStockLocationStrategy extends MultiChannelStockLocationStrategy {
  override async forAllocation(
    ctx: RequestContext,
    stockLocations: StockLocation[],
    orderLine: OrderLine,
    quantity: number,
  ) {
    return capShares(await super.forAllocation(ctx, stockLocations, orderLine, quantity), quantity);
  }
}
