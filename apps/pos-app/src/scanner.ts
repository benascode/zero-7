/**
 * Hand-held barcode scanners act as keyboards: they "type" the digits very fast and end with
 * Enter. This parser tells scans from human input by the time between keys.
 */
export interface ScanBuffer {
  chars: string;
  lastAt: number;
}

const MAX_KEY_GAP_MS = 50;
const MIN_LENGTH = 6;

export function emptyBuffer(): ScanBuffer {
  return { chars: '', lastAt: 0 };
}

export type ScanResult = { buffer: ScanBuffer; code?: string };

export function feed(buffer: ScanBuffer, key: string, at: number): ScanResult {
  const continues = buffer.chars.length > 0 && at - buffer.lastAt <= MAX_KEY_GAP_MS;
  if (key === 'Enter') {
    if (continues && buffer.chars.length >= MIN_LENGTH) {
      return { buffer: emptyBuffer(), code: buffer.chars };
    }
    return { buffer: emptyBuffer() };
  }
  if (key.length !== 1 || !/[0-9A-Za-z-]/.test(key)) {
    return { buffer: emptyBuffer() };
  }
  return { buffer: { chars: (continues ? buffer.chars : '') + key, lastAt: at } };
}

/** The check digit lives in @zero7/shared; re-exported here for existing callers. */
export { isValidGtin } from '@zero7/shared';
