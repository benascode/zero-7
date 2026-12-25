import type { EventData, ReceiptDocument } from '@zero7/contracts';
import { formatChf, rappen, type Locale } from '@zero7/shared';
import { escapeHtml, type Mail } from './templates.js';

const texts = {
  de: {
    title: { sale: 'Beleg', storno: 'Storno', return: 'Retoure' },
    subject: (title: string, number: string, store: string) => `${title} ${number} – ${store}`,
    intro: 'Vielen Dank für Ihren Einkauf. Hier ist Ihr Beleg.',
    introRefund: 'Hier ist der Beleg Ihrer Rückerstattung.',
    number: 'Beleg-Nr.',
    date: 'Datum',
    register: 'Kasse',
    original: 'Zu Beleg',
    discount: 'Rabatt',
    total: 'Total',
    rounding: 'Rundung',
    paid: 'Bezahlt',
    refunded: 'Zurückbezahlt',
    tendered: 'Bar erhalten',
    change: 'Rückgeld',
    payment: { cash: 'Bar', card: 'Karte', twint: 'TWINT' },
    refundPending: 'Rückzahlung bei Stripe ausstehend',
    refundFailed: 'Rückzahlung abgelehnt',
    vat: 'MWST',
    vatIncluded: 'Preise inkl. MWST',
    uid: 'UID',
  },
  fr: {
    title: { sale: 'Ticket', storno: 'Annulation', return: 'Retour' },
    subject: (title: string, number: string, store: string) => `${title} ${number} – ${store}`,
    intro: 'Merci pour votre achat. Voici votre ticket.',
    introRefund: 'Voici le ticket de votre remboursement.',
    number: 'N° de ticket',
    date: 'Date',
    register: 'Caisse',
    original: 'Ticket d’origine',
    discount: 'Rabais',
    total: 'Total',
    rounding: 'Arrondi',
    paid: 'Payé',
    refunded: 'Remboursé',
    tendered: 'Espèces reçues',
    change: 'Rendu',
    payment: { cash: 'Espèces', card: 'Carte', twint: 'TWINT' },
    refundPending: 'Remboursement en attente chez Stripe',
    refundFailed: 'Remboursement refusé',
    vat: 'TVA',
    vatIncluded: 'Prix TVA incluse',
    uid: 'IDE',
  },
  it: {
    title: { sale: 'Scontrino', storno: 'Storno', return: 'Reso' },
    subject: (title: string, number: string, store: string) => `${title} ${number} – ${store}`,
    intro: 'Grazie per il suo acquisto. Ecco il suo scontrino.',
    introRefund: 'Ecco lo scontrino del suo rimborso.',
    number: 'N. scontrino',
    date: 'Data',
    register: 'Cassa',
    original: 'Scontrino originale',
    discount: 'Sconto',
    total: 'Totale',
    rounding: 'Arrotondamento',
    paid: 'Pagato',
    refunded: 'Rimborsato',
    tendered: 'Contanti ricevuti',
    change: 'Resto',
    payment: { cash: 'Contanti', card: 'Carta', twint: 'TWINT' },
    refundPending: 'Rimborso in sospeso presso Stripe',
    refundFailed: 'Rimborso rifiutato',
    vat: 'IVA',
    vatIncluded: 'Prezzi IVA inclusa',
    uid: 'IDI',
  },
  en: {
    title: { sale: 'Receipt', storno: 'Cancellation', return: 'Return' },
    subject: (title: string, number: string, store: string) => `${title} ${number} – ${store}`,
    intro: 'Thank you for your purchase. Here is your receipt.',
    introRefund: 'Here is the receipt for your refund.',
    number: 'Receipt no.',
    date: 'Date',
    register: 'Till',
    original: 'Original receipt',
    discount: 'Discount',
    total: 'Total',
    rounding: 'Rounding',
    paid: 'Paid',
    refunded: 'Refunded',
    tendered: 'Cash received',
    change: 'Change',
    payment: { cash: 'Cash', card: 'Card', twint: 'TWINT' },
    refundPending: 'Refund pending at Stripe',
    refundFailed: 'Refund refused',
    vat: 'VAT',
    vatIncluded: 'Prices incl. VAT',
    uid: 'UID',
  },
} satisfies Record<Locale, unknown>;

const TEXTS = new Map(Object.entries(texts)) as ReadonlyMap<Locale, (typeof texts)['de']>;

function textsFor(locale: Locale): (typeof texts)['de'] {
  return TEXTS.get(locale) ?? texts.de;
}

/** Percent of a VAT rate in basis points, e.g. 810 → "8.1 %". */
const percent = (bp: number) => `${(bp / 100).toString()} %`;

/** Date and time in the store's time zone, in the customer's language. */
function when(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(`${locale}-CH`, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Zurich',
  }).format(new Date(iso));
}

type Row = { label: string; amount: string; strong?: boolean };

/** The receipt rows of the mail, shared by the text and the HTML part. */
function rows(r: ReceiptDocument, locale: Locale): { lines: Row[]; totals: Row[]; vat: Row[] } {
  const t = textsFor(locale);
  const chf = (amount: number) => formatChf(rappen(amount), `${locale}-CH`);
  const lines = r.lines.flatMap((l) => {
    const row: Row = {
      label: `${l.quantity} × ${l.name}${l.vatCode ? ` (${l.vatCode})` : ''}`,
      amount: chf(l.grossRappen),
    };
    return l.discountRappen === 0
      ? [row]
      : [row, { label: `  ${t.discount}`, amount: chf(-l.discountRappen) }];
  });
  const refund = r.kind !== 'sale';
  const totals: Row[] = [
    { label: t.total, amount: chf(r.totalRappen), strong: true },
    ...(r.roundingRappen !== 0 ? [{ label: t.rounding, amount: chf(r.roundingRappen) }] : []),
    {
      // A Stripe refund still open or refused is not "refunded".
      label: `${
        !refund
          ? t.paid
          : r.refund === 'pending'
            ? t.refundPending
            : r.refund === 'failed'
              ? t.refundFailed
              : t.refunded
      } (${t.payment[r.payment]})`,
      amount: chf(Math.abs(r.payableRappen)),
      strong: true,
    },
    ...(r.tenderedRappen !== undefined
      ? [
          { label: t.tendered, amount: chf(r.tenderedRappen) },
          { label: t.change, amount: chf(r.changeRappen ?? 0) },
        ]
      : []),
    // Card on a reader: brand, last digits and EMV data (card receipt rules).
    ...(r.card
      ? [
          {
            label: `${r.card.brand.toUpperCase()} **** ${r.card.last4}${r.card.accountType ? ` (${r.card.accountType})` : ''}`,
            amount: '',
          },
          ...(r.card.application || r.card.aid
            ? [
                {
                  label: [r.card.application, r.card.aid && `AID ${r.card.aid}`]
                    .filter(Boolean)
                    .join(' · '),
                  amount: '',
                },
              ]
            : []),
        ]
      : []),
  ];
  const vat = r.vat.map((v) => ({
    label: `${v.code} ${t.vat} ${percent(v.rateBp)} (${chf(v.grossRappen)})`,
    amount: chf(v.vatRappen),
  }));
  return { lines, totals, vat };
}

/** A receipt from the till, sent to the address the customer gave at the till. */
export function receiptMail(data: EventData<'pos.receipt.emailed'>): Mail {
  const { receipt: r, locale } = data;
  const t = textsFor(locale);
  const title = t.title[r.kind];
  const subject = t.subject(title, r.number, r.store.name);
  const { lines, totals, vat } = rows(r, locale);
  const head = [
    `${t.number}: ${r.number}`,
    `${t.date}: ${when(r.createdAt, locale)}`,
    ...(r.register ? [`${t.register}: ${r.register}`] : []),
    ...(r.originalNumber ? [`${t.original}: ${r.originalNumber}`] : []),
  ];
  const seller = [
    r.store.name,
    ...(r.store.address ? [r.store.address] : []),
    ...(r.store.uid ? [`${t.uid} ${r.store.uid}`] : []),
    ...[r.store.phone, r.store.email].filter((x): x is string => !!x),
  ];
  const intro = r.kind === 'sale' ? t.intro : t.introRefund;
  const line = (row: Row) => `${row.label}  ${row.amount}`;

  const text = [
    intro,
    '',
    ...seller,
    '',
    `${title}`,
    ...head,
    '',
    ...lines.map(line),
    '',
    ...totals.map(line),
    // Without a VAT number the seller shows no VAT.
    ...(vat.length > 0 ? ['', `${t.vatIncluded}:`, ...vat.map(line)] : []),
  ].join('\n');

  const cell = 'padding:4px 0;border-bottom:1px solid #eee';
  const table = (list: Row[]) =>
    `<table style="width:100%;border-collapse:collapse">\n${list
      .map(
        (row) =>
          `<tr${row.strong ? ' style="font-weight:bold"' : ''}><td style="${cell}">${escapeHtml(row.label)}</td>` +
          `<td style="${cell};text-align:right;white-space:nowrap">${escapeHtml(row.amount)}</td></tr>`,
      )
      .join('\n')}\n</table>`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#222">
<div style="max-width:420px;margin:0 auto;background:#fff;padding:24px;border-radius:8px">
<p>${escapeHtml(intro)}</p>
<p style="margin:16px 0 8px;font-size:18px;font-weight:bold">${escapeHtml(r.store.name)}</p>
<p style="margin:0 0 16px;color:#555;font-size:13px">${seller.slice(1).map(escapeHtml).join('<br>')}</p>
<p style="margin:0 0 4px;font-weight:bold">${escapeHtml(title)}</p>
<p style="margin:0 0 16px;color:#555;font-size:13px">${head.map(escapeHtml).join('<br>')}</p>
${table(lines)}
<div style="height:12px"></div>
${table(totals)}
${vat.length > 0 ? `<p style="margin:16px 0 4px;color:#555;font-size:13px">${escapeHtml(t.vatIncluded)}</p>\n${table(vat)}` : ''}
</div></body></html>`;
  return { to: data.to, subject, text, html };
}
