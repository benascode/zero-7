/**
 * Barcodes (GTIN): EAN-8, UPC-A (12), EAN-13 and GTIN-14 with the GS1 check digit (modulo 10).
 */

/** Computes the check digit for the digits without check digit. */
export function gtinCheckDigit(body: string): number {
  if (!/^\d+$/.test(body)) {
    throw new RangeError(`GTIN must contain digits only: "${body}"`);
  }
  const sum = [...body]
    .reverse()
    .reduce((acc, digit, i) => acc + Number(digit) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}

/** Checks length and check digit of a scanned or typed code. */
export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code.slice(-1));
}

/**
 * Prefix of the store's own codes. GS1 reserves 20–29 for in-store use, so they never clash
 * with manufacturer codes.
 */
export const INTERNAL_GTIN_PREFIX = '21';

const INTERNAL_SEQUENCE_DIGITS = 12 - INTERNAL_GTIN_PREFIX.length;

/** Highest sequence number that fits into an own EAN-13. */
export const INTERNAL_GTIN_MAX_SEQUENCE = 10 ** INTERNAL_SEQUENCE_DIGITS - 1;

/** Builds the own EAN-13 for a sequence number (from 1), for products without a manufacturer code. */
export function internalGtin(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > INTERNAL_GTIN_MAX_SEQUENCE) {
    throw new RangeError(`Invalid sequence number for an own barcode: ${sequence}`);
  }
  const body = INTERNAL_GTIN_PREFIX + String(sequence).padStart(INTERNAL_SEQUENCE_DIGITS, '0');
  return body + gtinCheckDigit(body);
}

/** Tells own codes apart from manufacturer codes. */
export function isInternalGtin(code: string): boolean {
  return code.length === 13 && code.startsWith(INTERNAL_GTIN_PREFIX) && isValidGtin(code);
}

const GTIN_LENGTHS = [8, 12, 13, 14] as const;

/**
 * All spellings of the same code: a UPC-A (12 digits) and the EAN-13 with a leading zero name the
 * same product; depending on the scanner settings either form arrives. Padding with zeros keeps
 * the check digit. Used to look up a scanned code.
 */
export function equivalentGtins(code: string): string[] {
  if (!isValidGtin(code)) return [];
  const padded = code.padStart(14, '0');
  return GTIN_LENGTHS.filter((length) => /^0*$/.test(padded.slice(0, 14 - length))).map((length) =>
    padded.slice(14 - length),
  );
}

/**
 * Canonical spelling for storage: the shortest of EAN-8, EAN-13 and GTIN-14. A UPC-A (12 digits)
 * becomes the EAN-13 with a leading zero, so the unique constraint in the database also holds
 * when the same code is entered in two spellings.
 */
export function canonicalGtin(code: string): string {
  const forms = equivalentGtins(code).filter((form) => form.length !== 12);
  const shortest = forms[0];
  if (!shortest) throw new RangeError(`Invalid barcode: "${code}"`);
  return shortest;
}
