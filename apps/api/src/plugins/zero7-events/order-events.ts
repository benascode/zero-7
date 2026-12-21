import { customer as customerSchema, type EventInput } from '@zero7/contracts';
import { truncate } from '@zero7/shared';

/** The order fields the events need; kept small so the mapping is easy to test. */
export interface OrderSnapshot {
  code: string;
  channelCode: string;
  totalWithTax: number;
  shippingWithTax: number;
  languageCode: string;
  customer?: { emailAddress: string; firstName?: string | null } | null;
  lines: {
    quantity: number;
    unitPriceWithTax: number;
    /** Line total incl. VAT after all discounts (prorated). */
    lineTotalWithTax?: number;
    productVariantId: string | number;
    sku: string;
    name: string;
    /** Stock allocated by commerce per location (empty if the variant tracks no stock). */
    locations?: { location: 'shop' | 'storeroom'; quantity: number }[];
  }[];
}

const locales = ['de', 'en', 'fr', 'it'] as const;
type Locale = (typeof locales)[number];

function locale(code: string): Locale {
  const short = code.slice(0, 2).toLowerCase();
  return (locales as readonly string[]).includes(short) ? (short as Locale) : 'de';
}

/** States in which an order counts as placed (payment authorised or settled). */
const placedStates = new Set(['PaymentAuthorized', 'PaymentSettled']);

/**
 * One entry per location (Vendure may record several allocations per line), never
 * more than the line quantity in total (see CappedStockLocationStrategy).
 */
function byLocation(
  items: { location: 'shop' | 'storeroom'; quantity: number }[],
  quantity: number,
): { location: 'shop' | 'storeroom'; quantity: number }[] {
  const sums = new Map<'shop' | 'storeroom', number>();
  let left = quantity;
  for (const i of items) {
    const q = Math.min(Math.max(i.quantity, 0), left);
    left -= q;
    sums.set(i.location, (sums.get(i.location) ?? 0) + q);
  }
  return [...sums].filter(([, q]) => q > 0).map(([location, q]) => ({ location, quantity: q }));
}

/** Order states that leave checkout as a placed order. */
export function isPlacedTransition(fromState: string, toState: string): boolean {
  return fromState === 'ArrangingPayment' && placedStates.has(toState);
}

/**
 * "Placed" event for a state transition, or undefined if the transition is not
 * relevant. It fires once, when checkout leaves ArrangingPayment.
 */
export function placedEventFor(
  fromState: string,
  toState: string,
  order: OrderSnapshot,
): EventInput<'commerce.order.placed'> | undefined {
  if (!isPlacedTransition(fromState, toState)) {
    return undefined;
  }
  return {
    orderCode: order.code,
    channel: order.channelCode === 'pos' ? 'pos' : 'web',
    lines: order.lines
      .filter((l) => l.quantity > 0)
      .map((l) => ({
        sku: l.sku,
        variantId: String(l.productVariantId),
        quantity: l.quantity,
        unitPriceRappen: l.unitPriceWithTax,
        ...(l.lineTotalWithTax !== undefined ? { lineTotalRappen: l.lineTotalWithTax } : {}),
        ...(l.name ? { name: truncate(l.name, 200) } : {}),
        ...(l.locations?.length ? { locations: byLocation(l.locations, l.quantity) } : {}),
      })),
    totalRappen: order.totalWithTax,
    shippingRappen: order.shippingWithTax,
    customer: notificationCustomer(order.customer, order.languageCode),
  };
}

/**
 * The customer part of the event, or undefined if Vendure's data does not fit the
 * contract (e.g. an unusual e-mail address): a missing confirmation must never block
 * the checkout, which runs in the same transaction.
 */
function notificationCustomer(
  customer: OrderSnapshot['customer'],
  languageCode: string,
): EventInput<'commerce.order.placed'>['customer'] {
  if (!customer) return undefined;
  const parsed = customerSchema.safeParse({
    email: customer.emailAddress,
    firstName: truncate(customer.firstName?.trim() ?? '', 100) || undefined,
    locale: locale(languageCode),
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * "Cancelled" event for one cancellation (full or partial). Vendure records the
 * cancelled quantity per order line in the ORDER_CANCELLATION history entry; the
 * order lines themselves already carry the reduced quantity at that point.
 */
export function cancelledEventFor(
  orderCode: string,
  cancelled: LineQuantity[],
  lines: LineRef[],
  placedAt?: Date,
): EventInput<'commerce.order.cancelled'> | undefined {
  const stock = stockLines(cancelled, lines);
  if (stock.length === 0) return undefined;
  return { orderCode, lines: stock, ...(placedAt ? { placedAt: placedAt.toISOString() } : {}) };
}

/**
 * "Modified" event for the items added to a placed order (Vendure order modification
 * lines with a positive quantity; reductions arrive as cancellations).
 */
export function modifiedEventFor(
  orderCode: string,
  modified: LineQuantity[],
  lines: LineRef[],
  allocations: AllocationRef[] = [],
): EventInput<'commerce.order.modified'> | undefined {
  // One entry per order line: a line modified twice has its additions together among
  // the newest allocations, and each allocation must count once.
  const perLine = new Map<string, LineQuantity>();
  for (const m of modified) {
    if (m.quantity <= 0) continue;
    const key = String(m.orderLineId);
    const entry = perLine.get(key) ?? { orderLineId: m.orderLineId, quantity: 0 };
    entry.quantity += m.quantity;
    perLine.set(key, entry);
  }
  const merged = [...perLine.values()];
  const stock = stockLines(merged, lines);
  if (stock.length === 0) return undefined;
  const added = newestAllocations(allocations, merged);
  return {
    orderCode,
    lines: stock.map((s) => {
      const byLocation = new Map<StockLocation, number>();
      for (const m of merged) {
        const line = lines.find((l) => String(l.id) === String(m.orderLineId));
        if (String(line?.productVariantId) !== s.variantId) continue;
        for (const a of added.get(String(m.orderLineId)) ?? []) {
          byLocation.set(a.location, (byLocation.get(a.location) ?? 0) + a.quantity);
        }
      }
      const locations = [...byLocation].map(([location, quantity]) => ({ location, quantity }));
      return locations.length > 0 ? { ...s, locations } : s;
    }),
  };
}

type StockLocation = 'shop' | 'storeroom';
/** An allocation of an order line; location undefined if it is no store location. */
export type AllocationRef = {
  id: string | number;
  orderLineId: string | number;
  location: StockLocation | undefined;
  quantity: number;
};

/**
 * The allocations of the units just added per order line: Vendure allocates them in the
 * modification's transaction, so they are the line's newest allocations (highest ids).
 */
export function newestAllocations(
  allocations: AllocationRef[],
  added: LineQuantity[],
): Map<string, { location: StockLocation; quantity: number }[]> {
  const result = new Map<string, { location: StockLocation; quantity: number }[]>();
  for (const a of added) {
    let rest = a.quantity;
    const picked: { location: StockLocation; quantity: number }[] = [];
    const newest = allocations
      .filter((x) => String(x.orderLineId) === String(a.orderLineId))
      .sort((x, y) => Number(y.id) - Number(x.id));
    for (const x of newest) {
      if (rest <= 0) break;
      const q = Math.min(rest, x.quantity);
      if (x.location) picked.push({ location: x.location, quantity: q });
      rest -= q;
    }
    result.set(String(a.orderLineId), picked);
  }
  return result;
}

type LineQuantity = { orderLineId: string | number; quantity: number };
type LineRef = { id: string | number; productVariantId: string | number; sku: string };

/** Positive quantities per variant; unknown lines and zero or negative quantities are left out. */
function stockLines(entries: LineQuantity[], lines: LineRef[]) {
  const byVariant = new Map<string, { sku: string; variantId: string; quantity: number }>();
  for (const c of entries) {
    const line = lines.find((l) => String(l.id) === String(c.orderLineId));
    if (!line || c.quantity <= 0) {
      continue;
    }
    const variantId = String(line.productVariantId);
    const entry = byVariant.get(variantId) ?? { sku: line.sku, variantId, quantity: 0 };
    entry.quantity += c.quantity;
    byVariant.set(variantId, entry);
  }
  return [...byVariant.values()];
}
