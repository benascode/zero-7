/**
 * Barcode-Handscanner arbeiten als Tastatur: sie „tippen“ die Ziffern sehr schnell
 * und schliessen mit Enter ab. Dieser Parser unterscheidet Scans von menschlicher
 * Eingabe anhand des Tastenabstands.
 */
export interface ScanBuffer {
  chars: string;
  lastAt: number;
}

export const MAX_KEY_GAP_MS = 50;
export const MIN_LENGTH = 6;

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

/** Prüfziffer-Prüfung liegt zentral in @zero7/shared; hier für bestehende Aufrufer weitergereicht. */
export { isValidGtin } from '@zero7/shared';
