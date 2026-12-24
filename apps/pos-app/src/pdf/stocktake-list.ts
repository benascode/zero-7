import { formatChf, rappen } from '@zero7/shared';
import type { Stocktake, StocktakeLine } from '../api/stock';
import { german, msg, type MessageKey, type Translate } from '../translate';
import { A4, PdfDocument, fitText, type PdfPage } from './pdf';

/**
 * Stocktake list (spec 5.6): counted quantity, average purchase price and stock value per
 * variant, totals per location; variants without a purchase price are marked. Values are
 * left out for staff who may not see purchase prices (the service sends null).
 */

export interface VariantName {
  name: string;
  detail: string;
}

export function locationLabel(location: StocktakeLine['location']): 'Laden' | 'Lager' {
  return location === 'shop' ? 'Laden' : 'Lager';
}

export interface ListRow {
  line: StocktakeLine;
  name: string;
  /** counted × average purchase price, Rappen; null without price or count. */
  stockValue: number | null;
}

export interface LocationTotal {
  location: StocktakeLine['location'];
  counted: number;
  stockValue: number;
  differenceValue: number;
  withoutCost: number;
}

export function listRows(
  s: Stocktake,
  names: Map<string, VariantName>,
  tr: Translate = german,
): ListRow[] {
  return s.lines
    .map((line) => {
      const n = names.get(line.variantId);
      const name = n
        ? [n.name, n.detail].filter(Boolean).join(' · ')
        : tr(msg('(unbekannter Artikel)'));
      const stockValue =
        line.counted === null || line.averageCost === null ? null : line.counted * line.averageCost;
      return { line, name, stockValue };
    })
    .sort(
      (a, b) =>
        a.line.location.localeCompare(b.line.location) ||
        a.name.localeCompare(b.name, 'de-CH') ||
        a.line.sku.localeCompare(b.line.sku),
    );
}

export function totals(rows: ListRow[]): LocationTotal[] {
  const by = new Map<string, LocationTotal>();
  for (const { line, stockValue } of rows) {
    const t = by.get(line.location) ?? {
      location: line.location,
      counted: 0,
      stockValue: 0,
      differenceValue: 0,
      withoutCost: 0,
    };
    t.counted += line.counted ?? 0;
    t.stockValue += stockValue ?? 0;
    t.differenceValue += line.value ?? 0;
    if (line.averageCost === null) t.withoutCost++;
    by.set(line.location, t);
  }
  return [...by.values()];
}

/** Whether the list shows purchase prices (the service redacts them per permission). */
export function showsValues(s: Stocktake): boolean {
  return s.lines.some((l) => l.averageCost !== null);
}

function title(s: Stocktake, tr: Translate): string {
  const kind = s.kind === 'full' ? tr(msg('Vollinventur')) : tr(msg('Teilinventur'));
  return `${kind} ${s.reference}`;
}

function when(s: Stocktake, tr: Translate, tag: string): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(tag, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Europe/Zurich',
    });
  if (s.status === 'closed' && s.closedAt) {
    return tr(msg('abgeschlossen {date}'), { date: fmt(s.closedAt) });
  }
  if (s.status === 'cancelled') return tr(msg('abgebrochen'));
  return tr(msg('offen seit {date} (Zwischenstand)'), {
    date: fmt(s.openedAt),
  });
}

const qty = (n: number | null) => (n === null ? '–' : String(n));
const signed = (n: number | null) => (n === null ? '–' : n > 0 ? `+${n}` : String(n));

const M = 12;
const ROW = 4.6;
const COLS = {
  code: M,
  name: M + 30,
  place: 110,
  expected: 132,
  counted: 144,
  diff: 156,
  cost: 174,
  value: A4.width - M,
};

/** Column headings: drawn from `from` (left) or up to `to` (right); must fit in between. */
export const HEADINGS: ReadonlyArray<{
  text: MessageKey;
  from: number;
  to: number;
  align: 'left' | 'right';
  values?: true;
}> = [
  { text: 'Code', from: COLS.code, to: COLS.name - 2, align: 'left' },
  { text: 'Artikel', from: COLS.name, to: COLS.place - 2, align: 'left' },
  { text: 'Ort', from: COLS.place, to: COLS.expected - 11, align: 'left' },
  { text: 'Soll', from: COLS.expected - 10, to: COLS.expected, align: 'right' },
  { text: 'Ist', from: COLS.counted - 11, to: COLS.counted, align: 'right' },
  { text: 'Diff.', from: COLS.diff - 11, to: COLS.diff, align: 'right' },
  { text: 'Ø EP', from: COLS.cost - 17, to: COLS.cost, align: 'right', values: true },
  { text: 'Lagerwert', from: COLS.cost + 1, to: COLS.value, align: 'right', values: true },
];
export const HEADING_SIZE = 8;

/** The list as A4 PDF; texts in the language of `tr`, dates and amounts per `tag`. */
export function stocktakePdf(
  s: Stocktake,
  names: Map<string, VariantName>,
  tr: Translate = german,
  tag = 'de-CH',
): Uint8Array {
  const chf = (r: number) => formatChf(rappen(r), tag);
  const place = (l: StocktakeLine['location']) => tr(locationLabel(l));
  const doc = new PdfDocument(title(s, tr));
  const rows = listRows(s, names, tr);
  const values = showsValues(s);
  let page!: PdfPage;
  let y = 0;
  const header = () => {
    page = doc.addPage();
    page.text(M, 16, title(s, tr), { size: 13, bold: true });
    page.text(M, 21.5, when(s, tr, tag), { size: 9 });
    y = 30;
    for (const h of HEADINGS) {
      if (h.values && !values) continue;
      page.text(h.align === 'left' ? h.from : h.to, y, tr(h.text), {
        size: HEADING_SIZE,
        bold: true,
        align: h.align,
      });
    }
    page.rule(M, y + 1.5, A4.width - 2 * M);
    y += ROW + 1;
  };
  header();
  const room = (needed: number) => {
    if (y + needed > A4.height - 16) header();
  };
  for (const { line, name, stockValue } of rows) {
    room(ROW);
    const t = { size: 8 } as const;
    page.text(COLS.code, y, fitText(line.sku, 28, 8), t);
    page.text(COLS.name, y, fitText(name, COLS.place - COLS.name - 2, 8), t);
    page.text(COLS.place, y, place(line.location), t);
    page.text(COLS.expected, y, qty(line.expected), { ...t, align: 'right' });
    page.text(COLS.counted, y, qty(line.counted), { ...t, align: 'right' });
    page.text(COLS.diff, y, signed(line.difference), { ...t, align: 'right' });
    if (values) {
      page.text(
        COLS.cost,
        y,
        line.averageCost === null ? `${tr(msg('kein EP'))} *` : chf(line.averageCost),
        {
          ...t,
          align: 'right',
        },
      );
      page.text(COLS.value, y, stockValue === null ? '–' : chf(stockValue), {
        ...t,
        align: 'right',
      });
    }
    y += ROW;
  }
  room(ROW * (3 + 2 * 2));
  page.rule(M, y - 2.5, A4.width - 2 * M);
  y += 2;
  for (const t of totals(rows)) {
    page.text(COLS.name, y, tr(msg('Total {place}'), { place: place(t.location) }), {
      size: 8.5,
      bold: true,
    });
    page.text(COLS.counted, y, String(t.counted), {
      size: 8.5,
      bold: true,
      align: 'right',
    });
    if (values) {
      page.text(COLS.value, y, chf(t.stockValue), { size: 8.5, bold: true, align: 'right' });
      y += ROW;
      page.text(
        COLS.name,
        y,
        tr(msg('Differenzwert {amount}'), { amount: chf(t.differenceValue) }),
        {
          size: 8,
        },
      );
      if (t.withoutCost > 0) {
        const text = tr(msg('{count} Artikel ohne Einkaufspreis'), {
          count: t.withoutCost,
        });
        page.text(COLS.place, y, `${text} *`, { size: 8 });
      }
    }
    y += ROW + 1;
  }
  if (values) {
    page.text(
      M,
      y + 2,
      `* ${tr(msg('ohne Einkaufspreis: nicht im Lagerwert enthalten. Einkaufspreise ohne MWST.'))}`,
      { size: 7 },
    );
  }
  doc.forEachPage((p, i, n) =>
    p.text(
      A4.width - M,
      A4.height - 8,
      tr(msg('Seite {page} von {pages}'), { page: i + 1, pages: n }),
      {
        size: 7,
        align: 'right',
      },
    ),
  );
  return doc.toBytes();
}

/** The same list as CSV for spreadsheets (semicolon, UTF-8 with BOM, Swiss Excel). */
export function stocktakeCsv(s: Stocktake, names: Map<string, VariantName>): string {
  const values = showsValues(s);
  const cell = (v: string | number | null) => {
    const t = v === null ? '' : String(v);
    // Quote, and defuse formulas when a spreadsheet opens the file.
    return `"${(/^[=+\-@\t\r]/.test(t) && typeof v === 'string' ? `'${t}` : t).replace(/"/g, '""')}"`;
  };
  const amount = (r: number | null) => (r === null ? null : r / 100);
  const head = ['code', 'artikel', 'ort', 'soll', 'ist', 'differenz'];
  if (values) head.push('ep_durchschnitt_chf', 'lagerwert_chf', 'differenzwert_chf', 'ohne_ep');
  const lines = [head.map(cell).join(';')];
  for (const { line, name, stockValue } of listRows(s, names)) {
    const row: (string | number | null)[] = [
      line.sku,
      name,
      locationLabel(line.location),
      line.expected,
      line.counted,
      line.difference,
    ];
    if (values)
      row.push(
        amount(line.averageCost),
        amount(stockValue),
        amount(line.value),
        line.averageCost === null ? 'ja' : '',
      );
    lines.push(row.map(cell).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
