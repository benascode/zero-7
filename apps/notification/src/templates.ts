import type { EventData } from '@zero7/contracts';
import { formatChf, rappen, type Locale } from '@zero7/shared';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Escapes text for HTML element content and quoted attributes. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const texts = {
  de: {
    subject: (code: string) => `Ihre Bestellung ${code} bei zero-7`,
    greeting: (name?: string) => (name ? `Guten Tag ${name}` : 'Guten Tag'),
    thanks: 'Vielen Dank für Ihre Bestellung. Wir haben sie erhalten und bereiten sie vor.',
    order: 'Bestellnummer',
    shipping: 'Versand',
    total: 'Total inkl. MWST',
    closing: 'Freundliche Grüsse\nIhr zero-7 Team',
  },
  en: {
    subject: (code: string) => `Your zero-7 order ${code}`,
    greeting: (name?: string) => (name ? `Hello ${name}` : 'Hello'),
    thanks: 'Thank you for your order. We have received it and are preparing it.',
    order: 'Order number',
    shipping: 'Shipping',
    total: 'Total incl. VAT',
    closing: 'Kind regards\nYour zero-7 team',
  },
  fr: {
    subject: (code: string) => `Votre commande ${code} chez zero-7`,
    greeting: (name?: string) => (name ? `Bonjour ${name}` : 'Bonjour'),
    thanks: 'Merci pour votre commande. Nous l’avons bien reçue et la préparons.',
    order: 'Numéro de commande',
    shipping: 'Livraison',
    total: 'Total TVA incluse',
    closing: 'Meilleures salutations\nVotre équipe zero-7',
  },
  it: {
    subject: (code: string) => `Il suo ordine ${code} presso zero-7`,
    greeting: (name?: string) => (name ? `Buongiorno ${name}` : 'Buongiorno'),
    thanks: 'Grazie per il suo ordine. Lo abbiamo ricevuto e lo stiamo preparando.',
    order: 'Numero d’ordine',
    shipping: 'Spedizione',
    total: 'Totale IVA inclusa',
    closing: 'Cordiali saluti\nIl team di zero-7',
  },
} satisfies Record<Locale, unknown>;

const chf = (amount: number, locale: Locale) => formatChf(rappen(amount), `${locale}-CH`);

function layout(title: string, body: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,Helvetica,sans-serif;color:#222">
<div style="max-width:560px;margin:0 auto;background:#fff;padding:24px;border-radius:8px">
<p style="font-size:20px;font-weight:bold;margin:0 0 16px">zero-7</p>
${body}
</div></body></html>`;
}

/** Order confirmation for a web order, in the customer's language. */
export function orderConfirmation(data: EventData<'commerce.order.placed'>): Mail | undefined {
  if (data.channel !== 'web' || !data.customer) {
    return undefined;
  }
  const { customer } = data;
  const t = texts[customer.locale];
  const lines = data.lines.map((l) => ({
    label: `${l.quantity} × ${l.name ?? l.sku}`,
    // The line total is authoritative: prorated discounts do not always split evenly per unit.
    amount: chf(l.lineTotalRappen ?? l.quantity * l.unitPriceRappen, customer.locale),
  }));
  if (data.shippingRappen) {
    lines.push({ label: t.shipping, amount: chf(data.shippingRappen, customer.locale) });
  }
  const total = chf(data.totalRappen, customer.locale);
  const subject = t.subject(data.orderCode);

  const text = [
    `${t.greeting(customer.firstName)}`,
    '',
    t.thanks,
    '',
    `${t.order}: ${data.orderCode}`,
    '',
    ...lines.map((l) => `${l.label}  ${l.amount}`),
    `${t.total}: ${total}`,
    '',
    t.closing,
  ].join('\n');

  const rows = lines
    .map(
      (l) =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${escapeHtml(l.label)}</td>` +
        `<td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right">${escapeHtml(l.amount)}</td></tr>`,
    )
    .join('\n');
  const html = layout(
    subject,
    `<p>${escapeHtml(t.greeting(customer.firstName))}</p>
<p>${escapeHtml(t.thanks)}</p>
<p><strong>${escapeHtml(t.order)}:</strong> ${escapeHtml(data.orderCode)}</p>
<table style="width:100%;border-collapse:collapse">
${rows}
<tr><td style="padding:8px 0;font-weight:bold">${escapeHtml(t.total)}</td><td style="padding:8px 0;text-align:right;font-weight:bold">${escapeHtml(total)}</td></tr>
</table>
<p style="white-space:pre-line">${escapeHtml(t.closing)}</p>`,
  );
  return { to: customer.email, subject, text, html };
}

/** Reorder notice for the staff (German, internal). */
export function reorderNotice(
  data: EventData<'inventory.reorder.required'>,
  to: string | undefined,
): Mail | undefined {
  if (!to) {
    return undefined;
  }
  const subject = `Nachbestellen: ${data.sku} (Bestand ${data.onHand}, Minimum ${data.minimum})`;
  const text = [
    `Der Bestand von Artikel ${data.sku} ist unter das Minimum gefallen.`,
    '',
    `Bestand: ${data.onHand}`,
    `Minimum: ${data.minimum}`,
    '',
    'Die vollständige Nachbestellliste steht im Lager unter «Nachbestellen».',
  ].join('\n');
  const html = layout(
    subject,
    `<p>Der Bestand von Artikel <strong>${escapeHtml(data.sku)}</strong> ist unter das Minimum gefallen.</p>
<p>Bestand: ${data.onHand}<br>Minimum: ${data.minimum}</p>
<p>Die vollständige Nachbestellliste steht im Lager unter «Nachbestellen».</p>`,
  );
  return { to, subject, text, html };
}
