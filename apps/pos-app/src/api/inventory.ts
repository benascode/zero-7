import { request } from './client';
import { msg } from '../translate';

/** Signed-in person with their permissions in the default channel. */
export interface User {
  identifier: string;
  permissions: string[];
}

interface StockLevel {
  stockOnHand: number;
  stockLocation: { id: string; name: string };
}

export interface Variant {
  id: string;
  sku: string;
  name: string;
  /** Rappen including VAT */
  priceWithTax: number;
  customFields: { gtin: string | null };
  product: { id: string; name: string };
  stockLevels: StockLevel[];
}

interface Choice {
  id: string;
  name: string;
}

export interface CaptureFormData {
  categories: Choice[];
  taxCategories: Array<Choice & { isDefault: boolean }>;
}

export interface ProductHit {
  id: string;
  name: string;
  optionGroups: Array<{ code: string; name: string }>;
}

/** Input of the mutation `captureProduct` (schema: apps/api, plugin zero7-inventory). */
export interface CaptureProductInput {
  productId?: string;
  name?: string;
  categoryId?: string;
  gtin?: string;
  price: number;
  taxCategoryId?: string;
  size?: string;
  color?: string;
}

const USER_FIELDS = `identifier channels { code permissions }`;
const VARIANT_FIELDS = `id sku name priceWithTax customFields { gtin } product { id name }
  stockLevels { stockOnHand stockLocation { id name } }`;

interface CurrentUser {
  identifier: string;
  channels: Array<{ code: string; permissions: string[] }>;
}

function toUser(current: CurrentUser): User {
  return {
    identifier: current.identifier,
    permissions: [...new Set(current.channels.flatMap((channel) => channel.permissions))],
  };
}

export async function fetchCurrentUser(): Promise<User | null> {
  const data = await request<{ me: CurrentUser | null }>(`query Me { me { ${USER_FIELDS} } }`);
  return data.me ? toUser(data.me) : null;
}

/** Signs in. Returns the person or a message for display (e.g. wrong password). */
export async function login(username: string, password: string): Promise<User | string> {
  const data = await request<{
    login: ({ __typename: 'CurrentUser' } & CurrentUser) | { __typename: string; message?: string };
  }>(
    `mutation Login($username: String!, $password: String!) {
      login(username: $username, password: $password, rememberMe: true) {
        __typename
        ... on CurrentUser { ${USER_FIELDS} }
        ... on ErrorResult { message }
      }
    }`,
    { username, password },
  );
  if (data.login.__typename === 'CurrentUser') return toUser(data.login as CurrentUser);
  return data.login.__typename === 'InvalidCredentialsError'
    ? msg('Benutzername oder Passwort ist falsch')
    : ('message' in data.login && data.login.message) || msg('Anmeldung fehlgeschlagen');
}

export async function logout(): Promise<void> {
  await request(`mutation Logout { logout { success } }`);
}

/** Looks up the variant of a code; `null` = unknown. An invalid code is an error. */
export async function findVariantByGtin(gtin: string): Promise<Variant | null> {
  const data = await request<{ variantByGtin: Variant | null }>(
    `query VariantByGtin($gtin: String!) { variantByGtin(gtin: $gtin) { ${VARIANT_FIELDS} } }`,
    { gtin },
  );
  return data.variantByGtin;
}

export async function fetchCaptureFormData(): Promise<CaptureFormData> {
  const data = await request<{
    facets: { items: Array<{ values: Choice[] }> };
    taxCategories: { items: Array<Choice & { isDefault: boolean }> };
  }>(
    `query CaptureFormData {
      facets(options: { filter: { code: { eq: "category" } } }) { items { values { id name } } }
      taxCategories { items { id name isDefault } }
    }`,
  );
  return {
    categories: data.facets.items[0]?.values ?? [],
    taxCategories: data.taxCategories.items,
  };
}

export async function searchProducts(term: string): Promise<ProductHit[]> {
  const data = await request<{ products: { items: ProductHit[] } }>(
    `query SearchProducts($term: String!) {
      products(options: { filter: { name: { contains: $term } }, take: 8, sort: { name: ASC } }) {
        items { id name optionGroups { code name } }
      }
    }`,
    { term },
  );
  return data.products.items;
}

export async function captureProduct(input: CaptureProductInput): Promise<Variant> {
  const data = await request<{ captureProduct: Variant }>(
    `mutation CaptureProduct($input: CaptureProductInput!) {
      captureProduct(input: $input) { ${VARIANT_FIELDS} }
    }`,
    { input },
  );
  return data.captureProduct;
}
