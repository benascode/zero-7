/**
 * Strichcodes (GTIN): EAN-8, UPC-A (12), EAN-13 und GTIN-14 mit GS1-Prüfziffer (Modulo 10).
 */

/** Berechnet die Prüfziffer zu den Ziffern ohne Prüfziffer. */
export function gtinCheckDigit(body: string): number {
  if (!/^\d+$/.test(body)) {
    throw new RangeError(`GTIN darf nur Ziffern enthalten: "${body}"`);
  }
  const sum = [...body]
    .reverse()
    .reduce((acc, digit, i) => acc + Number(digit) * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10;
}

/** Prüft Länge und Prüfziffer eines gescannten oder eingetippten Codes. */
export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code.slice(-1));
}

/**
 * Präfix für eigene Codes. Der Bereich 20–29 ist von GS1 für die interne Verwendung im Geschäft
 * reserviert und kollidiert nie mit Hersteller-Codes.
 */
export const INTERNAL_GTIN_PREFIX = '21';

const INTERNAL_SEQUENCE_DIGITS = 12 - INTERNAL_GTIN_PREFIX.length;

/** Höchste Laufnummer, die in einen eigenen EAN-13 passt. */
export const INTERNAL_GTIN_MAX_SEQUENCE = 10 ** INTERNAL_SEQUENCE_DIGITS - 1;

/** Erzeugt den eigenen EAN-13 zu einer fortlaufenden Nummer (ab 1), für Artikel ohne Hersteller-Code. */
export function internalGtin(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > INTERNAL_GTIN_MAX_SEQUENCE) {
    throw new RangeError(`Ungültige Laufnummer für eigenen Strichcode: ${sequence}`);
  }
  const body = INTERNAL_GTIN_PREFIX + String(sequence).padStart(INTERNAL_SEQUENCE_DIGITS, '0');
  return body + gtinCheckDigit(body);
}

/** Erkennt eigene Codes (im Unterschied zu Hersteller-Codes). */
export function isInternalGtin(code: string): boolean {
  return code.length === 13 && code.startsWith(INTERNAL_GTIN_PREFIX) && isValidGtin(code);
}

const GTIN_LENGTHS = [8, 12, 13, 14] as const;

/**
 * Alle Schreibweisen desselben Codes: Ein UPC-A (12 Stellen) und der EAN-13 mit führender Null
 * bezeichnen denselben Artikel; je nach Scanner-Einstellung kommt die eine oder die andere Form an.
 * Die Prüfziffer bleibt beim Auffüllen mit Nullen gleich. Für die Suche nach einem gescannten Code.
 */
export function equivalentGtins(code: string): string[] {
  if (!isValidGtin(code)) return [];
  const padded = code.padStart(14, '0');
  return GTIN_LENGTHS.filter((length) => /^0*$/.test(padded.slice(0, 14 - length))).map((length) =>
    padded.slice(14 - length),
  );
}

/**
 * Einheitliche Schreibweise zum Speichern: die kürzeste unter EAN-8, EAN-13 und GTIN-14. Ein UPC-A
 * (12 Stellen) wird so zum EAN-13 mit führender Null. Damit greift die Eindeutigkeit in der
 * Datenbank auch dann, wenn derselbe Code in zwei Schreibweisen erfasst wird.
 */
export function canonicalGtin(code: string): string {
  const forms = equivalentGtins(code).filter((form) => form.length !== 12);
  const shortest = forms[0];
  if (!shortest) throw new RangeError(`Ungültiger Strichcode: "${code}"`);
  return shortest;
}
