/**
 * Money is an integer number of Rappen everywhere in the system (ADR-0004).
 * Never calculate with floating point numbers.
 */
export type Rappen = number & { readonly __brand: 'Rappen' };

export function rappen(value: number): Rappen {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Amount must be an integer number of Rappen, got: ${value}`);
  }
  return value as Rappen;
}

/** Converts a francs string like "49.90" exactly into Rappen (no float rounding errors). */
export function parseChf(input: string): Rappen {
  // Linear, no backtracking risk: anchored, bounded decimals
  // eslint-disable-next-line security/detect-unsafe-regex
  const match = /^(-)?(\d+)(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) {
    throw new RangeError(`Invalid CHF amount: "${input}"`);
  }
  const [, sign, francs = '0', cents = ''] = match;
  const value = Number(francs) * 100 + Number(cents.padEnd(2, '0'));
  return rappen(sign ? -value : value);
}

/**
 * Rounds half-up to 5 Rappen, as usual for cash payments in Switzerland.
 * Only for cash at the till, never on receipt lines.
 */
export function roundTo5Rappen(amount: Rappen): Rappen {
  const sign = amount < 0 ? -1 : 1;
  const abs = Math.abs(amount);
  const rounded = Math.floor((abs + 2) / 5) * 5;
  return rappen(sign * rounded || 0);
}

const chfFormatters = new Map<string, Intl.NumberFormat>();

/** Formats Rappen as a CHF amount, e.g. "CHF 49.90" (de-CH). */
export function formatChf(amount: Rappen, locale = 'de-CH'): string {
  let formatter = chfFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'CHF',
    });
    chfFormatters.set(locale, formatter);
  }
  return formatter.format(amount / 100);
}
