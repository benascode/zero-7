import { UserInputError, type ID } from '@vendure/core';
import { canonicalGtin, isValidGtin } from '@zero7/shared';

/** Input of the mutation `captureProduct` (schema in api/api-extensions.ts). */
export interface CaptureProductInput {
  productId?: ID | null;
  name?: string | null;
  categoryId?: ID | null;
  facetValueIds?: ID[] | null;
  gtin?: string | null;
  price: number;
  taxCategoryId?: ID | null;
  size?: string | null;
  color?: string | null;
}

/** Checked input: texts trimmed, empty values removed, barcode in canonical spelling. */
export interface CaptureData {
  productId?: ID;
  name?: string;
  categoryId?: ID;
  facetValueIds: ID[];
  /** Missing for products without a manufacturer code: an own code is assigned then. */
  gtin?: string;
  price: number;
  taxCategoryId?: ID;
  size?: string;
  color?: string;
}

const MAX_NAME_LENGTH = 200;
const MAX_OPTION_LENGTH = 40;

const text = (value: string | null | undefined) => value?.trim().replace(/\s+/g, ' ') || undefined;

/**
 * Checks the required fields of the quick capture (specification phase 2, section 4): either a
 * new product (name and category) or another variant of an existing one. Messages are shown at
 * the till and stay German.
 */
export function normalizeCaptureInput(input: CaptureProductInput): CaptureData {
  const scanned = input.gtin?.trim();
  if (scanned && !isValidGtin(scanned)) {
    throw new UserInputError('Ungültiger Strichcode: Länge oder Prüfziffer stimmt nicht');
  }
  // Store the canonical spelling so the database's unique constraint applies
  const gtin = scanned ? canonicalGtin(scanned) : undefined;
  // Rappen including VAT (ADR-0004)
  if (!Number.isSafeInteger(input.price) || input.price <= 0) {
    throw new UserInputError('Verkaufspreis fehlt oder ist ungültig');
  }
  const name = text(input.name);
  const size = text(input.size);
  const color = text(input.color);
  if (name && name.length > MAX_NAME_LENGTH) {
    throw new UserInputError('Name ist zu lang');
  }
  if ([size, color].some((value) => value && value.length > MAX_OPTION_LENGTH)) {
    throw new UserInputError('Grösse oder Farbe ist zu lang');
  }
  if ([size, color].some((value) => value && optionCode(value) === '')) {
    throw new UserInputError('Grösse und Farbe brauchen Buchstaben oder Ziffern');
  }

  const data: CaptureData = {
    ...(gtin && { gtin }),
    price: input.price,
    facetValueIds: input.facetValueIds ?? [],
    ...(input.taxCategoryId && { taxCategoryId: input.taxCategoryId }),
    ...(size && { size }),
    ...(color && { color }),
  };
  if (input.productId) {
    if (name || input.categoryId || data.facetValueIds.length > 0) {
      throw new UserInputError(
        'Name, Kategorie und Merkmale gehören zum Artikel und lassen sich hier nicht ändern',
      );
    }
    return { ...data, productId: input.productId };
  }
  if (!name) throw new UserInputError('Name fehlt');
  if (!input.categoryId) throw new UserInputError('Kategorie fehlt');
  return { ...data, name, categoryId: input.categoryId };
}

/** Comparison form of a name: «Blau» and « blau » are the same option, «62/68» and «62-68» are not. */
export function optionKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Code of an option from its name: «Gr. 62/68» → «gr-62-68». */
export function optionCode(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
