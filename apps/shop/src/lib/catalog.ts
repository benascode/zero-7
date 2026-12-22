import { cache } from 'react';
import { shopApi } from './vendure';

/** Catalogue reads of the shop (Vendure shop API, shop channel). */

export type Price = { value: number } | { min: number; max: number };

export interface ProductCard {
  slug: string;
  name: string;
  image: string | null;
  /** Article type for the drawing shown without a photo. */
  category: Category | null;
  price: Price;
  inStock: boolean;
}

export interface FacetValue {
  id: string;
  code: string;
  name: string;
}

export const PAGE_SIZE = 24;

/** Category codes of the catalogue structure (apps/api/src/scripts/catalog-structure.ts). */
export const CATEGORIES = ['baby', 'kids', 'shoes', 'toys', 'strollers'] as const;
export type Category = (typeof CATEGORIES)[number];

/** The first category among a product's facet value codes (category facet only). */
export function categoryOf(values: readonly { facet: string; code: string }[]): Category | null {
  const codes: readonly string[] = CATEGORIES;
  const hit = values.find((v) => v.facet === 'category' && codes.includes(v.code));
  return (hit?.code as Category | undefined) ?? null;
}
export const AGE_GROUPS = ['a0', 'a1', 'a4', 'a8', 'a12'] as const;

interface SearchItem {
  slug: string;
  productName: string;
  productAsset: { preview: string } | null;
  facetValueIds: string[];
  priceWithTax: { value?: number; min?: number; max?: number };
  inStock: boolean;
}

const SEARCH = `query Search($input: SearchInput!) {
  search(input: $input) {
    totalItems
    items {
      slug productName inStock facetValueIds
      productAsset { preview }
      priceWithTax { ... on SinglePrice { value } ... on PriceRange { min max } }
    }
  }
}`;

function toCard(i: SearchItem, categories: ReadonlyMap<string, Category>): ProductCard {
  const p = i.priceWithTax;
  return {
    slug: i.slug,
    name: i.productName,
    image: i.productAsset ? `${i.productAsset.preview}?preset=medium` : null,
    category: i.facetValueIds.map((id) => categories.get(id)).find(Boolean) ?? null,
    price: p.value !== undefined ? { value: p.value } : { min: p.min ?? 0, max: p.max ?? 0 },
    inStock: i.inStock,
  };
}

/** Facet values by facet code and value code ("category" → "baby" → id). */
export const facetValues = cache(async function facetValues(
  locale: string,
): Promise<Map<string, Map<string, FacetValue>>> {
  const data = await shopApi<{
    facets: { items: { code: string; values: FacetValue[] }[] };
  }>(
    `query Facets { facets(options: { take: 100 }) { items { code values { id code name } } } }`,
    {},
    locale,
  );
  return new Map(data.facets.items.map((f) => [f.code, new Map(f.values.map((v) => [v.code, v]))]));
});

/** Category facet value ids → category code, read once per request. */
const categoryIds = cache(async (locale: string): Promise<Map<string, Category>> => {
  const values = (await facetValues(locale)).get('category') ?? new Map<string, FacetValue>();
  const ids = new Map<string, Category>();
  for (const v of values.values()) {
    const category = categoryOf([{ facet: 'category', code: v.code }]);
    if (category) ids.set(v.id, category);
  }
  return ids;
});

export async function searchProducts(
  input: { term?: string; facetValueIds?: string[]; page?: number },
  locale: string,
): Promise<{ total: number; items: ProductCard[] }> {
  const page = Math.max(1, input.page ?? 1);
  const data = await shopApi<{ search: { totalItems: number; items: SearchItem[] } }>(
    SEARCH,
    {
      input: {
        term: input.term || undefined,
        // All given values must match (category and age, for example).
        facetValueFilters: (input.facetValueIds ?? []).map((id) => ({ and: id })),
        groupByProduct: true,
        take: PAGE_SIZE,
        skip: (page - 1) * PAGE_SIZE,
        sort: input.term ? undefined : { name: 'ASC' },
      },
    },
    locale,
  );
  const categories = await categoryIds(locale);
  return {
    total: data.search.totalItems,
    items: data.search.items.map((i) => toCard(i, categories)),
  };
}

/** The newest released products (category "Neu"). */
export async function newProducts(locale: string): Promise<ProductCard[]> {
  const data = await shopApi<{
    products: {
      items: {
        slug: string;
        name: string;
        featuredAsset: { preview: string } | null;
        facetValues: { code: string; facet: { code: string } }[];
        variants: { priceWithTax: number; stockLevel: string }[];
      }[];
    };
  }>(
    `query NewProducts {
      products(options: { take: ${PAGE_SIZE}, sort: { createdAt: DESC } }) {
        items {
          slug name featuredAsset { preview } facetValues { code facet { code } }
          variants { priceWithTax stockLevel }
        }
      }
    }`,
    {},
    locale,
  );
  return data.products.items
    .filter((p) => p.variants.length > 0)
    .map((p) => {
      const prices = p.variants.map((v) => v.priceWithTax);
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      return {
        slug: p.slug,
        name: p.name,
        image: p.featuredAsset ? `${p.featuredAsset.preview}?preset=medium` : null,
        category: categoryOf(p.facetValues.map((f) => ({ facet: f.facet.code, code: f.code }))),
        price: min === max ? { value: min } : { min, max },
        inStock: p.variants.some((v) => v.stockLevel !== 'OUT_OF_STOCK'),
      };
    });
}

export interface ProductDetail {
  id: string;
  name: string;
  description: string;
  images: string[];
  facets: { facet: string; name: string }[];
  category: Category | null;
  variants: {
    id: string;
    name: string;
    priceWithTax: number;
    stockLevel: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' | string;
    options: { group: string; name: string }[];
  }[];
}

/** Request-scoped: metadata and page of one request share the lookup. */
export const product = cache(productUncached);

async function productUncached(slug: string, locale: string): Promise<ProductDetail | null> {
  const data = await shopApi<{
    product: {
      id: string;
      name: string;
      description: string;
      featuredAsset: { preview: string } | null;
      assets: { preview: string }[];
      facetValues: { name: string; code: string; facet: { code: string } }[];
      variants: {
        id: string;
        name: string;
        priceWithTax: number;
        stockLevel: string;
        options: { name: string; group: { name: string } }[];
      }[];
    } | null;
  }>(
    `query Product($slug: String!) {
      product(slug: $slug) {
        id name description
        featuredAsset { preview } assets { preview }
        facetValues { name code facet { code } }
        variants { id name priceWithTax stockLevel options { name group { name } } }
      }
    }`,
    { slug },
    locale,
  );
  const p = data.product;
  if (!p) return null;
  const images = [
    ...new Set([p.featuredAsset, ...p.assets].filter(Boolean).map((a) => a!.preview)),
  ].map((u) => `${u}?preset=large`);
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    images,
    facets: p.facetValues.map((f) => ({ facet: f.facet.code, name: f.name })),
    category: categoryOf(p.facetValues.map((f) => ({ facet: f.facet.code, code: f.code }))),
    variants: p.variants.map((v) => ({
      id: v.id,
      name: v.name,
      priceWithTax: v.priceWithTax,
      stockLevel: v.stockLevel,
      options: v.options.map((o) => ({ group: o.group.name, name: o.name })),
    })),
  };
}
