/**
 * Geldbeträge werden im ganzen System als Ganzzahl in Rappen geführt (ADR-0004).
 * Nie mit Gleitkommazahlen rechnen.
 */
export type Rappen = number & { readonly __brand: 'Rappen' };

export function rappen(value: number): Rappen {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Betrag muss eine ganze Zahl in Rappen sein, erhalten: ${value}`);
  }
  return value as Rappen;
}

/** Wandelt einen Franken-String wie "49.90" exakt in Rappen um (ohne Float-Rundungsfehler). */
export function parseChf(input: string): Rappen {
  // Linear, kein Backtracking-Risiko: verankert, begrenzte Nachkommastellen
  // eslint-disable-next-line security/detect-unsafe-regex
  const match = /^(-)?(\d+)(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) {
    throw new RangeError(`Ungültiger CHF-Betrag: "${input}"`);
  }
  const [, sign, francs = '0', cents = ''] = match;
  const value = Number(francs) * 100 + Number(cents.padEnd(2, '0'));
  return rappen(sign ? -value : value);
}

/**
 * Rundet auf 5 Rappen (kaufmännisch), wie bei Barzahlung in der Schweiz üblich.
 * Nur an der Kasse für Bar anwenden, nie auf Belegpositionen.
 */
export function roundTo5Rappen(amount: Rappen): Rappen {
  const sign = amount < 0 ? -1 : 1;
  const abs = Math.abs(amount);
  const rounded = Math.floor((abs + 2) / 5) * 5;
  return rappen(sign * rounded || 0);
}

const chfFormatters = new Map<string, Intl.NumberFormat>();

/** Formatiert Rappen als CHF-Betrag, z. B. "CHF 49.90" (de-CH). */
export function formatChf(amount: Rappen, locale = 'de-CH'): string {
  let formatter = chfFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: 'CHF' });
    chfFormatters.set(locale, formatter);
  }
  return formatter.format(amount / 100);
}
