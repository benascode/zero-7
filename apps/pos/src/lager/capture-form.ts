import { isValidGtin, parseChf } from '@zero7/shared';
import type { CaptureProductInput, ProductHit } from '../api/inventory';

/** Zustand des Kurzerfassungs-Formulars (Spezifikation Phase 2, Abschnitt 4). */
export interface CaptureFormState {
  /** Neuer Artikel oder weitere Variante eines bestehenden. */
  mode: 'new' | 'existing';
  /** Gescannter Code; leer = Artikel ohne Hersteller-Code, die API vergibt einen eigenen. */
  gtin: string;
  name: string;
  categoryId: string;
  /** Verkaufspreis in Franken, wie eingetippt («29.90»). */
  price: string;
  taxCategoryId: string;
  size: string;
  color: string;
  product: ProductHit | null;
}

export type CaptureField = 'gtin' | 'name' | 'categoryId' | 'price' | 'product' | 'size' | 'color';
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

/** Welche Optionen ein bestehender Artikel verlangt (Gruppen-Code «size» oder «…-size»). */
export function requiredOptions(product: ProductHit | null): { size: boolean; color: boolean } {
  const has = (kind: string) =>
    !!product?.optionGroups.some((g) => g.code === kind || g.code.endsWith(`-${kind}`));
  return { size: has('size'), color: has('color') };
}

/** Franken-Eingabe in Rappen; 0 bei ungültiger Eingabe. */
function parsePrice(value: string): number {
  try {
    return parseChf(value);
  } catch {
    return 0;
  }
}

/**
 * Prüft das Formular und baut die Eingabe für `captureProduct`. Die API prüft alles noch einmal;
 * hier geht es um sofortige, feldgenaue Rückmeldung.
 */
export function buildCaptureInput(
  form: CaptureFormState,
): { ok: true; input: CaptureProductInput } | { ok: false; errors: CaptureFormErrors } {
  const errors: CaptureFormErrors = {};
  const text = (value: string) => value.trim().replace(/\s+/g, ' ');

  const gtin = form.gtin.trim();
  if (gtin && !isValidGtin(gtin)) errors.gtin = 'Ungültiger Strichcode';

  const price = parsePrice(form.price);
  if (price <= 0) errors.price = 'Preis in Franken, z. B. 29.90';

  // Bei einer weiteren Variante zählen nur die Optionen, die der Artikel hat: Ein Wert aus einem
  // inzwischen ausgeblendeten Feld darf nicht mitgeschickt werden.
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
    if (!form.product) errors.product = 'Artikel wählen';
    else if (!needs.size && !needs.color) {
      errors.product =
        'Dieser Artikel hat keine Grösse oder Farbe; bitte als neuen Artikel erfassen';
    }
    if (needs.size && !size) errors.size = 'Grösse fehlt';
    if (needs.color && !color) errors.color = 'Farbe fehlt';
    if (form.product) input.productId = form.product.id;
  } else {
    const name = text(form.name);
    if (!name) errors.name = 'Name fehlt';
    if (!form.categoryId) errors.categoryId = 'Kategorie wählen';
    input.name = name;
    input.categoryId = form.categoryId;
  }

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, input };
}
