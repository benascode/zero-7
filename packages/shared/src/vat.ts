import { rappen, type Rappen } from './money.js';

/** Swiss VAT rates since 1 Jan 2024 in basis points (1 % = 100). */
export const VAT_RATES_CH = {
  standard: 810,
  reduced: 260,
  accommodation: 380,
  zero: 0,
} as const;

export type VatCategory = keyof typeof VAT_RATES_CH;

/** VAT share of a gross amount (Swiss prices include VAT). */
export function vatFromGross(gross: Rappen, category: VatCategory): Rappen {
  // category is a closed union type, not a user-supplied key
  // eslint-disable-next-line security/detect-object-injection
  const bp = VAT_RATES_CH[category];
  // gross * bp / (10000 + bp), rounded half-up to whole Rappen
  return rappen(Math.round((gross * bp) / (10_000 + bp)));
}

/**
 * Swiss company number (UID), e.g. CHE-123.456.789; with the suffix MWST, TVA or IVA (the
 * same in German, French, Italian) when registered for VAT.
 */
export const SWISS_UID = /^CHE-\d{3}\.\d{3}\.\d{3}( (MWST|TVA|IVA))?$/;

/** Registered for VAT: the UID carries the suffix MWST, TVA or IVA. */
export function vatRegistered(uid: string | undefined): boolean {
  return /\s(MWST|TVA|IVA)$/.test(uid ?? '');
}
