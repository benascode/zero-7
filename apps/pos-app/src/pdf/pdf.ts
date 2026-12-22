/**
 * Minimal PDF writer for labels and lists: A4 pages with text in the standard fonts Helvetica
 * and Helvetica-Bold (WinAnsi, no embedding) and filled rectangles. Coordinates are millimetres
 * from the top left corner. Small on purpose: no dependency, nothing to load at run time
 * (the till's CSP allows only its own scripts).
 */

export const A4 = { width: 210, height: 297 };
const PT = 72 / 25.4; // points per millimetre

export interface TextOptions {
  size?: number; // points
  bold?: boolean;
  align?: 'left' | 'right' | 'center';
}

// Advance widths (1/1000 em) of ASCII 32–126 from the Adobe font metrics.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

// WinAnsi bytes 0x80–0x9F that differ from Latin-1.
const WIN_ANSI = new Map<string, number>([
  ['€', 0x80],
  ['‚', 0x82],
  ['„', 0x84],
  ['…', 0x85],
  ['‘', 0x91],
  ['’', 0x92],
  ['“', 0x93],
  ['”', 0x94],
  ['•', 0x95],
  ['–', 0x96],
  ['—', 0x97],
  // Narrow and thin spaces (fr-CH digit groups) as non-breaking space.
  ['\u202F', 0xa0],
  ['\u2009', 0xa0],
]);

/** The text as WinAnsi bytes (one char code per byte); characters outside it become '?'. */
export function winAnsi(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0)!;
    const mapped = WIN_ANSI.get(ch);
    if (mapped !== undefined) out += String.fromCharCode(mapped);
    else if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) out += ch;
    else if (code === 9 || code === 10) out += ' ';
    else out += '?';
  }
  return out;
}

function charWidth(code: number, bold: boolean): number {
  const table = bold ? HELVETICA_BOLD : HELVETICA;
  if (code >= 32 && code <= 126) return table[code - 32]!;
  if (code >= 0xc0) {
    // Accented letters: the width of the base letter.
    const base = String.fromCharCode(code).normalize('NFD').charCodeAt(0);
    if (base >= 32 && base <= 126) return table[base - 32]!;
  }
  if (code === 0xdf) return 611; // ß
  if (code === 0xa0) return table[0]!; // non-breaking space: as wide as a space
  return 556;
}

/** Width of the text in millimetres. */
export function textWidth(text: string, size: number, bold = false): number {
  let units = 0;
  for (const ch of winAnsi(text)) units += charWidth(ch.charCodeAt(0), bold);
  return (units / 1000) * size * (25.4 / 72);
}

/** Shortens the text with '…' to fit the width (millimetres). */
export function fitText(text: string, width: number, size: number, bold = false): string {
  if (textWidth(text, size, bold) <= width) return text;
  let s = text;
  while (s.length > 0 && textWidth(`${s}…`, size, bold) > width) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

function num(n: number): string {
  return Number(n.toFixed(3)).toString();
}

function pdfString(text: string): string {
  let out = '(';
  for (const ch of winAnsi(text)) {
    const code = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (code > 126) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += ch;
  }
  return `${out})`;
}

export class PdfPage {
  readonly ops: string[] = [];

  text(x: number, y: number, text: string, o: TextOptions = {}): void {
    const size = o.size ?? 10;
    const bold = o.bold ?? false;
    const w = textWidth(text, size, bold);
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    this.ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${num(size)} Tf ${num(left * PT)} ${num((A4.height - y) * PT)} Td ${pdfString(text)} Tj ET`,
    );
  }

  /** Filled black rectangle; y is the top edge. */
  rect(x: number, y: number, width: number, height: number): void {
    this.ops.push(
      `${num(x * PT)} ${num((A4.height - y - height) * PT)} ${num(width * PT)} ${num(height * PT)} re f`,
    );
  }

  /** Horizontal rule of the given thickness (millimetres). */
  rule(x: number, y: number, width: number, thickness = 0.2): void {
    this.rect(x, y - thickness / 2, width, thickness);
  }
}

export class PdfDocument {
  private readonly pages: PdfPage[] = [];

  constructor(private readonly title: string) {}

  addPage(): PdfPage {
    const p = new PdfPage();
    this.pages.push(p);
    return p;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** For page footers once all pages exist ("page 1 of 3"). */
  forEachPage(fn: (page: PdfPage, index: number, count: number) => void): void {
    this.pages.forEach((p, i) => fn(p, i, this.pages.length));
  }

  /** The file as bytes (every char code of the built string is below 256). */
  toBytes(): Uint8Array {
    if (this.pages.length === 0) this.addPage();
    const objects: string[] = [];
    const add = (body: string) => objects.push(body); // the new length is the object number
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    );
    const f2 = add(
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    );
    const info = add(`<< /Title ${pdfString(this.title)} /Producer (zero7) >>`);
    const kids: number[] = [];
    for (const page of this.pages) {
      const content = page.ops.join('\n');
      const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${num(A4.width * PT)} ${num(A4.height * PT)}] ` +
            `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`,
        ),
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] =
      `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Uint8Array.from(out, (c) => c.charCodeAt(0));
  }
}

/** Offers bytes as a download (PDF or CSV) without leaving the app. */
export function download(bytes: Uint8Array | string, filename: string, type: string): void {
  const blob = new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
