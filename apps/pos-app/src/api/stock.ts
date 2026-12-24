import { ApiError, request } from './client';
import { msg } from '../translate';
import { parseServiceResponse } from './pos';

/** Inventory service (ADR-0008) under the till's own origin, like the pos service. */
const INVENTORY_URL: string = import.meta.env.VITE_INVENTORY_API_URL ?? '/inventory';

export type Location = 'shop' | 'storeroom';

export interface StocktakeLine {
  variantId: string;
  sku: string;
  location: Location;
  expected: number | null;
  counted: number | null;
  difference: number | null;
  /** Rappen excluding VAT; null without a price or without ReadPurchasePrice. */
  averageCost: number | null;
  value: number | null;
}

export interface StocktakeHead {
  id: string;
  reference: string;
  kind: 'partial' | 'full';
  status: 'open' | 'closed' | 'cancelled';
  openedAt: string;
  closedAt: string | null;
}

export interface Stocktake extends StocktakeHead {
  lines: StocktakeLine[];
}

/** Business messages of the inventory service, shown in German. */
const MESSAGES: ReadonlyMap<string, string> = new Map([
  ['a full stocktake is already open', msg('Es läuft bereits eine Vollinventur')],
  [
    'close the open stocktakes before a full stocktake',
    msg('Zuerst die offenen Teilinventuren abschliessen'),
  ],
  [
    'the article is already counted in another open stocktake',
    msg('Dieser Artikel wird bereits in einer anderen offenen Inventur gezählt'),
  ],
  ['stocktake is not open', msg('Diese Inventur ist nicht mehr offen')],
  ['stocktake not found', msg('Inventur nicht gefunden')],
  ['invalid input', msg('Ungültige Eingabe')],
  ['no goods receipt with this reference', msg('Kein Wareneingang mit dieser Referenz')],
  [
    'a full stocktake is open: bookings are blocked until it is closed',
    msg('Vollinventur läuft – Buchungen sind bis zum Abschluss gesperrt'),
  ],
]);

async function call<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${INVENTORY_URL}${path}`, {
      method: init?.method ?? 'GET',
      credentials: 'include',
      headers: init ? { 'Content-Type': 'application/json' } : undefined,
      body: init ? JSON.stringify(init.body) : undefined,
    });
    body = response.status === 204 ? null : await response.json().catch(() => undefined);
  } catch {
    throw new ApiError(msg('Keine Verbindung zum Server'), 'network');
  }
  return parseServiceResponse<T>(response.status, body, MESSAGES);
}

const id = (s: string) => encodeURIComponent(s);

export const listStocktakes = () => call<StocktakeHead[]>('/stocktakes');
export const fetchStocktake = (stocktakeId: string) =>
  call<Stocktake>(`/stocktakes/${id(stocktakeId)}`);

export const openStocktake = (
  input:
    | { kind: 'full'; reference: string }
    | {
        kind: 'partial';
        reference: string;
        location?: Location;
        variants: { variantId: string; sku: string }[];
      },
) => call<Stocktake>('/stocktakes', { method: 'POST', body: input });

/** A scan adds 1 (`add`), a typed quantity overwrites (`counted`). */
export const countStock = (
  stocktakeId: string,
  item: { variantId: string; sku: string; location: Location } & (
    { add: number } | { counted: number }
  ),
) =>
  call<Stocktake>(`/stocktakes/${id(stocktakeId)}/counts`, {
    method: 'POST',
    body: { items: [item] },
  });

export const closeStocktake = (stocktakeId: string, uncounted: 'zero' | 'keep') =>
  call<Stocktake>(`/stocktakes/${id(stocktakeId)}/close`, { method: 'POST', body: { uncounted } });

export const cancelStocktake = (stocktakeId: string) =>
  call<Stocktake>(`/stocktakes/${id(stocktakeId)}/cancel`, { method: 'POST', body: {} });

/** Received quantities per variant of a goods receipt (labels "all from this receipt"). */
export const fetchReceiptLines = (reference: string) =>
  call<{ variantId: string; sku: string; quantity: number }[]>(`/receipts/${id(reference)}`);

export interface VariantInfo {
  id: string;
  sku: string;
  name: string;
  /** Size and colour from the variant's options. */
  detail: string;
  priceWithTax: number;
  gtin: string | null;
}

interface VariantNode {
  id: string;
  sku: string;
  name: string;
  priceWithTax: number;
  customFields: { gtin: string | null };
  product: { name: string };
  options: { name: string }[];
}

const INFO_FIELDS = `id sku name priceWithTax customFields { gtin } product { name } options { name }`;

function toInfo(v: VariantNode): VariantInfo {
  return {
    id: v.id,
    sku: v.sku,
    name: v.product.name,
    detail: v.options.map((o) => o.name).join(' · '),
    priceWithTax: v.priceWithTax,
    gtin: v.customFields.gtin,
  };
}

/** Names, prices and codes of variants by id (admin API), in pages of 100. */
export async function fetchVariantInfo(ids: string[]): Promise<Map<string, VariantInfo>> {
  const out = new Map<string, VariantInfo>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 100) {
    const page = unique.slice(i, i + 100);
    const data = await request<{ productVariants: { items: VariantNode[] } }>(
      `query VariantInfo($ids: [String!]!, $take: Int!) {
        productVariants(options: { filter: { id: { in: $ids } }, take: $take }) { items { ${INFO_FIELDS} } }
      }`,
      { ids: page, take: page.length },
    );
    for (const v of data.productVariants.items) out.set(v.id, toInfo(v));
  }
  return out;
}

export interface FacetChoice {
  id: string;
  name: string;
  facet: string;
}

/** Categories and brands for the area of a partial stocktake. */
export async function fetchAreaChoices(): Promise<FacetChoice[]> {
  const data = await request<{
    facets: {
      items: { code: string; values: { id: string; name: string }[] }[];
    };
  }>(
    `query AreaChoices {
      facets(options: { filter: { code: { in: ["category", "brand"] } } }) {
        items { code values { id name } }
      }
    }`,
  );
  return data.facets.items.flatMap((f) =>
    f.values
      .map((v) => ({ id: v.id, name: v.name, facet: f.code }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de-CH')),
  );
}

/** All variants of products with the facet value (category or brand), including drafts. */
export async function fetchAreaVariants(
  facetValueId: string,
): Promise<{ variantId: string; sku: string }[]> {
  const out: { variantId: string; sku: string }[] = [];
  for (let skip = 0; ; skip += 100) {
    const data = await request<{
      products: {
        items: { variants: { id: string; sku: string }[] }[];
        totalItems: number;
      };
    }>(
      `query AreaVariants($facetValueId: String!, $skip: Int!) {
        products(options: { filter: { facetValueId: { eq: $facetValueId } }, skip: $skip, take: 100 }) {
          items { variants { id sku } } totalItems
        }
      }`,
      { facetValueId, skip },
    );
    for (const p of data.products.items) {
      for (const v of p.variants) out.push({ variantId: v.id, sku: v.sku });
    }
    if (skip + 100 >= data.products.totalItems) return out;
  }
}
