import { percentToBp, type PricedLine } from './receipt.js';

/** Prices, names and VAT rates of variants, from the commerce core. */
export interface Catalog {
  variants(
    ids: readonly string[],
    credentials: Record<string, string>,
  ): Promise<Map<string, Omit<PricedLine, 'quantity'>>>;
}

const query = `query PosVariants($ids: [String!]!) {
  productVariants(options: { filter: { id: { in: $ids } }, take: 100 }) {
    items { id sku name priceWithTax taxRateApplied { value } }
  }
}`;

/**
 * Reads variants from the commerce admin API with the staff member's own credentials:
 * the till never sets prices, and no service account is needed.
 */
export function commerceCatalog(adminApiUrl: string, doFetch: typeof fetch = fetch): Catalog {
  return {
    async variants(ids, credentials) {
      const res = await doFetch(adminApiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...credentials },
        body: JSON.stringify({ query, variables: { ids } }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        throw new Error(`commerce admin API: HTTP ${res.status}`);
      }
      const body = (await res.json()) as {
        data?: {
          productVariants: {
            items: {
              id: string;
              sku: string;
              name: string;
              priceWithTax: number;
              taxRateApplied: { value: number };
            }[];
          };
        };
        errors?: { message: string }[];
      };
      if (body.errors?.length || !body.data) {
        throw new Error(`commerce admin API: ${body.errors?.[0]?.message ?? 'no data'}`);
      }
      return new Map(
        body.data.productVariants.items.map((v) => [
          String(v.id),
          {
            variantId: String(v.id),
            sku: v.sku,
            name: v.name,
            unitPriceRappen: v.priceWithTax,
            vatRateBp: percentToBp(v.taxRateApplied.value),
          },
        ]),
      );
    },
  };
}
