import { describe, expect, it } from 'vitest';
import { LABELS_PER_SHEET, labelsPdf } from './labels';
import { PdfDocument, fitText, textWidth, winAnsi } from './pdf';

const text = (bytes: Uint8Array) => String.fromCharCode(...bytes);

describe('pdf writer', () => {
  it('writes a valid cross-reference table', () => {
    const doc = new PdfDocument('Test (1)');
    doc.addPage().text(10, 10, 'Grösse 104 – CHF 12.90', { bold: true });
    const pdf = text(doc.toBytes());
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    // Every offset points at its object.
    const entries = pdf
      .slice(xref)
      .split('\n')
      .slice(3)
      .filter((l) => l.endsWith(' n '));
    entries.forEach((e, i) => {
      expect(pdf.slice(Number(e.slice(0, 10))).startsWith(`${i + 1} 0 obj`)).toBe(true);
    });
    // Umlaut and dash in WinAnsi octal escapes, brackets escaped.
    expect(pdf).toContain('(Gr\\366sse 104 \\226 CHF 12.90) Tj');
    expect(pdf).toContain('/Title (Test \\(1\\))');
  });

  it('maps text to WinAnsi and measures it', () => {
    expect(winAnsi('€ ✓̈')).toBe('\x80 ??');
    expect(textWidth('ii', 10)).toBeLessThan(textWidth('MM', 10));
    expect(textWidth('Ä', 10)).toBe(textWidth('A', 10));
    const fitted = fitText('Wollfleece-Overall mit Kapuze und Ohren', 30, 9, true);
    expect(fitted.endsWith('…')).toBe(true);
    expect(textWidth(fitted, 9, true)).toBeLessThanOrEqual(30);
  });
});

describe('labels', () => {
  const label = { gtin: '2900000000018', name: 'Winterjacke', detail: '104 · blau', price: 12990 };

  it('fills sheets of 24 and skips used labels', () => {
    const pages = (pdf: Uint8Array) => Number(/\/Count (\d+)/.exec(text(pdf))![1]);
    expect(pages(labelsPdf(Array(LABELS_PER_SHEET).fill(label)))).toBe(1);
    expect(pages(labelsPdf(Array(LABELS_PER_SHEET).fill(label), 1))).toBe(2);
  });

  it('prints name, price, digits and bars', () => {
    const pdf = text(labelsPdf([label]));
    expect(pdf).toContain('(Winterjacke) Tj');
    expect(pdf).toContain('(2900000000018) Tj');
    expect(pdf).toMatch(/\(CHF(\\240| )129\.90\) Tj/);
    expect((pdf.match(/ re f/g) ?? []).length).toBeGreaterThan(20);
  });

  it('prints codes without a retail symbol as digits only', () => {
    const pdf = text(labelsPdf([{ ...label, gtin: '14006381333938' }]));
    expect(pdf).toContain('(14006381333938) Tj');
    expect(pdf).not.toContain(' re f');
  });
});
