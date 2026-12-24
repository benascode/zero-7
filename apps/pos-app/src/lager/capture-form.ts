import { isValidGtin, parseChf } from '@zero7/shared';
import { msg } from '../translate';
import type { CaptureProductInput, ProductHit } from '../api/inventory';

/** State of the quick capture form (specification phase 2, section 4). */
export interface CaptureFormState {
  /** New product or another variant of an existing one. */
  mode: 'new' | 'existing';
  /** Scanned code; empty = product without a manufacturer code, the API assigns an own one. */
  gtin: string;
  name: string;
  categoryId: string;
  /** Sales price in francs as typed («29.90»). */
  price: string;
  taxCategoryId: string;
  size: string;
  color: string;
  product: ProductHit | null;
}

type CaptureField = 'gtin' | 'name' | 'categoryId' | 'price' | 'product' | 'size' | 'color';
export type CaptureFormErrors = Partial<Record<CaptureField, string>>;

export function emptyCaptureForm(gtin: string, taxCategoryId: string): CaptureFormState {
  return {
    mode: 'new',
    gtin,
    name: '',
    categoryId: '',
    price: '',
    taxCategoryId,
    size: '',
    color: '',
    product: null,
  };
}

/** Which options an existing product needs (group code «size» or «…-size»). */
export function requiredOptions(product: ProductHit | null): {
  size: boolean;
  color: boolean;
} {
  const has = (kind: string) =>
    !!product?.optionGroups.some((g) => g.code === kind || g.code.endsWith(`-${kind}`));
  return { size: has('size'), color: has('color') };
}

/** Franc input in Rappen; 0 for invalid input. */
function parsePrice(value: string): number {
  try {
    return parseChf(value);
  } catch {
    return 0;
  }
}

/**
 * Checks the form and builds the input for `captureProduct`. The API checks everything again;
 * this is about immediate feedback per field.
 */
export function buildCaptureInput(
  form: CaptureFormState,
): { ok: true; input: CaptureProductInput } | { ok: false; errors: CaptureFormErrors } {
  const errors: CaptureFormErrors = {};
  const text = (value: string) => value.trim().replace(/\s+/g, ' ');

  const gtin = form.gtin.trim();
  if (gtin && !isValidGtin(gtin)) errors.gtin = msg('Ungültiger Strichcode');

  const price = parsePrice(form.price);
  if (price <= 0) errors.price = msg('Preis in Franken, z. B. 29.90');

  // For another variant only the product's options count: a value from a field hidden
  // in the meantime must not be sent.
  const needs = requiredOptions(form.product);
  const size = form.mode === 'new' || needs.size ? text(form.size) : '';
  const color = form.mode === 'new' || needs.color ? text(form.color) : '';
  const input: CaptureProductInput = {
    price,
    ...(gtin && { gtin }),
    ...(form.taxCategoryId && { taxCategoryId: form.taxCategoryId }),
    ...(size && { size }),
    ...(color && { color }),
  };

  if (form.mode === 'existing') {
    if (!form.product) errors.product = msg('Artikel wählen');
    else if (!needs.size && !needs.color) {
      errors.product = msg(
        'Dieser Artikel hat keine Grösse oder Farbe; bitte als neuen Artikel erfassen',
      );
    }
    if (needs.size && !size) errors.size = msg('Grösse fehlt');
    if (needs.color && !color) errors.color = msg('Farbe fehlt');
    if (form.product) input.productId = form.product.id;
  } else {
    const name = text(form.name);
    if (!name) errors.name = msg('Name fehlt');
    if (!form.categoryId) errors.categoryId = msg('Kategorie wählen');
    input.name = name;
    input.categoryId = form.categoryId;
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, input };
}
