import { canonicalGtin, isValidGtin } from '@zero7/shared';
import type { BarcodeDetector as Detector } from 'barcode-detector/ponyfill';

/**
 * Camera scanning (spec phase 2, step 7). The browser's own BarcodeDetector where it reads
 * retail codes (Chrome on Android), otherwise ZXing compiled to WebAssembly (Safari on
 * iPad/iPhone, Firefox). The fallback loads only when the camera is opened, and its .wasm
 * comes from the till itself (CSP: script-src 'self' 'wasm-unsafe-eval').
 */

/** Window event the camera sends for a code; useScanner treats it like a hand scanner. */
export const SCAN_EVENT = 'zero7:scan';

const FORMATS = ['ean_13', 'ean_8', 'upc_a'] as const;

export type BarcodeReader = Pick<Detector, 'detect'>;

export function cameraAvailable(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export async function createReader(): Promise<BarcodeReader> {
  const native = (globalThis as { BarcodeDetector?: typeof Detector }).BarcodeDetector;
  if (native) {
    const supported: readonly string[] = await native
      .getSupportedFormats()
      .catch((): string[] => []);
    if (FORMATS.every((f) => supported.includes(f))) return new native({ formats: [...FORMATS] });
  }
  const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
    import('barcode-detector/ponyfill'),
    import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? wasmUrl : prefix + path,
    },
  });
  return new BarcodeDetector({ formats: [...FORMATS] });
}

/**
 * Accepts a read code once: valid GTINs only (a misread rarely has a valid check digit), and
 * the same code again only after a pause. `last.at` is when the code was last *seen*
 * (see `readFrame`), so a code held in front of the camera counts once, however long.
 */
export function acceptRead(
  last: { code: string; at: number } | null,
  code: string,
  at: number,
  pauseMs = 1500,
): boolean {
  if (!isValidGtin(code)) return false;
  return !last || last.code !== code || at - last.at >= pauseMs;
}

/** When each code was last seen (camera time, ms). */
export type SeenCodes = Map<string, number>;

/**
 * One camera frame: the accepted code (at most one; null if none). A code in view keeps
 * its pause going, so it counts again only after it was out of view for `pauseMs`, also
 * with several codes in the picture.
 */
export function readFrame(
  seen: SeenCodes,
  codes: string[],
  at: number,
  pauseMs = 1500,
): string | null {
  let accepted: string | null = null;
  for (const code of codes) {
    // One article, one key: UPC-A and its EAN-13 spelling count as the same code.
    const key = isValidGtin(code) ? canonicalGtin(code) : code;
    const last = seen.get(key);
    if (
      accepted === null &&
      acceptRead(last === undefined ? null : { code, at: last }, code, at, pauseMs)
    ) {
      accepted = code;
    }
    // Refreshed: the accepted code and codes still in their pause. A code that may count
    // but waits behind the accepted one (new, or back after its pause) counts next frame.
    if (code === accepted || (last !== undefined && at - last < pauseMs)) seen.set(key, at);
  }
  for (const [code, t] of seen) if (at - t > 60_000) seen.delete(code);
  return accepted;
}

export function sendScan(code: string): void {
  window.dispatchEvent(new CustomEvent<string>(SCAN_EVENT, { detail: code }));
}
