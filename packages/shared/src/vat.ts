import { rappen, type Rappen } from './money.js';

/** Schweizer MWST-Sätze ab 1.1.2024 in Basispunkten (1 % = 100). */
export const VAT_RATES_CH = {
  standard: 810,
  reduced: 260,
  accommodation: 380,
  zero: 0,
} as const;

export type VatCategory = keyof typeof VAT_RATES_CH;

/** Berechnet den MWST-Anteil aus einem Bruttobetrag (Preise in CH sind inkl. MWST). */
export function vatFromGross(gross: Rappen, category: VatCategory): Rappen {
  // category ist ein geschlossener Union-Typ, kein Benutzereingabe-Schlüssel
  // eslint-disable-next-line security/detect-object-injection
  const bp = VAT_RATES_CH[category];
  // gross * bp / (10000 + bp), kaufmännisch auf ganze Rappen gerundet
  return rappen(Math.round((gross * bp) / (10_000 + bp)));
}
