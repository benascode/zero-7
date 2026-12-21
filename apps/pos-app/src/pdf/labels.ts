import { eanBarcode, formatChf, rappen } from '@zero7/shared';
import { PdfDocument, fitText, textWidth, type PdfPage } from './pdf';

/**
 * Labels for A4 sheets with 3 × 8 labels of 70 × 37 mm (spec 5.2, open point 2: the common
 * format without margins, e.g. Herma 4453 / Avery 3475). Each label: name, size/colour,
 * price and the EAN barcode with its digits.
 */
export const SHEET = { columns: 3, rows: 8, width: 70, height: 37, top: 0.5, left: 0 };
export const LABELS_PER_SHEET = SHEET.columns * SHEET.rows;

export interface Label {
  gtin: string;
  name: string;
  /** Size and colour, e.g. "104 · blau"; empty if the product has no variants. */
  detail: string;
  /** Rappen including VAT */
  price: number;
}

const PAD = 3;
const MODULE = 0.33; // mm, EAN at 100 % magnification
const BAR_HEIGHT = 14;

/** One label per copy; `skip` leaves the first labels of a partly used sheet empty. */
export function labelsPdf(labels: Label[], skip = 0): Uint8Array {
  const doc = new PdfDocument('Etiketten');
  let page: PdfPage | undefined;
  labels.forEach((label, i) => {
    const slot = (i + skip) % LABELS_PER_SHEET;
    if (!page || slot === 0) page = doc.addPage();
    const x = SHEET.left + (slot % SHEET.columns) * SHEET.width;
    const y = SHEET.top + Math.floor(slot / SHEET.columns) * SHEET.height;
    drawLabel(page, x, y, label);
  });
  return doc.toBytes();
}

function drawLabel(page: PdfPage, x: number, y: number, label: Label): void {
  const inner = SHEET.width - 2 * PAD;
  const price = formatChf(rappen(label.price));
  page.text(x + PAD, y + PAD + 3, fitText(label.name, inner, 9, true), { size: 9, bold: true });
  page.text(x + SHEET.width - PAD, y + PAD + 8, price, { size: 11, bold: true, align: 'right' });
  const priceWidth = inner - textWidth(price, 11, true) - 2;
  if (label.detail) {
    page.text(x + PAD, y + PAD + 7.5, fitText(label.detail, priceWidth, 8), { size: 8 });
  }
  let code;
  try {
    code = eanBarcode(label.gtin);
  } catch {
    // GTIN-14 and other codes without a retail symbol: digits only.
    page.text(x + SHEET.width / 2, y + 26, label.gtin, { size: 10, align: 'center' });
    return;
  }
  const width = code.modules.length * MODULE;
  const left = x + (SHEET.width - width) / 2;
  const top = y + 13;
  const guards = new Set(code.guards);
  // Runs of bars are drawn as one rectangle each.
  for (let m = 0; m < code.modules.length;) {
    if (code.modules.charAt(m) !== '1') {
      m++;
      continue;
    }
    let end = m;
    while (
      end < code.modules.length &&
      code.modules.charAt(end) === '1' &&
      guards.has(end) === guards.has(m)
    )
      end++;
    page.rect(left + m * MODULE, top, (end - m) * MODULE, BAR_HEIGHT + (guards.has(m) ? 2 : 0));
    m = end;
  }
  page.text(x + SHEET.width / 2, top + BAR_HEIGHT + 4.6, code.digits, { size: 8, align: 'center' });
}
