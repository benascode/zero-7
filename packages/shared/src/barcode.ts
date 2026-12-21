import { isValidGtin } from './gtin.js';

/**
 * Bar patterns of EAN-13 and EAN-8 for printed labels: one character per module, '1' for a
 * bar and '0' for a space, without quiet zones. UPC-A (12 digits) prints as EAN-13 with a
 * leading 0; GTIN-14 has no retail symbol and is refused.
 */
const L = [
  '0001101',
  '0011001',
  '0010011',
  '0111101',
  '0100011',
  '0110001',
  '0101111',
  '0111011',
  '0110111',
  '0001011',
];
const G = L.map((p) =>
  [...p]
    .reverse()
    .map((b) => (b === '1' ? '0' : '1'))
    .join(''),
);
const R = L.map((p) => [...p].map((b) => (b === '1' ? '0' : '1')).join(''));
// Parity of the left half of EAN-13, chosen by the first digit (L = 'L', G = 'G').
const PARITY = [
  'LLLLLL',
  'LLGLGG',
  'LLGGLG',
  'LLGGGL',
  'LGLLGG',
  'LGGLLG',
  'LGGGLL',
  'LGLGLG',
  'LGLGGL',
  'LGGLGL',
];

export interface Barcode {
  /** The symbol's digits: 13 for EAN-13, 8 for EAN-8. */
  digits: string;
  /** 95 modules (EAN-13) or 67 modules (EAN-8). */
  modules: string;
  /** Module indexes of the guard bars, which are drawn longer. */
  guards: number[];
}

export function eanBarcode(gtin: string): Barcode {
  if (!isValidGtin(gtin) || gtin.length === 14) {
    throw new RangeError(`no EAN symbol for "${gtin}"`);
  }
  const digits = gtin.length === 12 ? `0${gtin}` : gtin;
  const d = [...digits].map(Number);
  let left: string;
  let right: string;
  if (digits.length === 13) {
    const parity = PARITY.at(d[0]!)!;
    left = d
      .slice(1, 7)
      .map((n, i) => (parity.charAt(i) === 'L' ? L.at(n) : G.at(n)))
      .join('');
    right = d
      .slice(7)
      .map((n) => R.at(n))
      .join('');
  } else {
    left = d
      .slice(0, 4)
      .map((n) => L.at(n))
      .join('');
    right = d
      .slice(4)
      .map((n) => R.at(n))
      .join('');
  }
  const modules = `101${left}01010${right}101`;
  const half = left.length;
  const guards = [0, 1, 2, 3 + half, 4 + half, 5 + half, 6 + half, 7 + half];
  guards.push(modules.length - 3, modules.length - 2, modules.length - 1);
  return { digits, modules, guards };
}
