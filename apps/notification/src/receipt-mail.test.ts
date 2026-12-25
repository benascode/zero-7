import { createEvent, type ReceiptDocument } from '@zero7/contracts';
import { describe, expect, it } from 'vitest';
import { mailFor } from './notification.service.js';
import { receiptMail } from './receipt-mail.js';

const receipt: ReceiptDocument = {
  store: {
    name: 'zero-7 GmbH',
    address: 'Beispielweg 1, 8000 Zürich',
    uid: 'CHE-123.456.789 MWST',
  },
  number: '2026-000001',
  kind: 'sale',
  createdAt: '2026-12-22T10:00:00.000Z',
  register: 'Zentrale Kasse',
  lines: [
    {
      name: 'Body <rot>',
      quantity: 2,
      unitPriceRappen: 2495,
      grossRappen: 4990,
      discountRappen: 499,
      netRappen: 4491,
      vatCode: 'A',
    },
    {
      name: 'Buch',
      quantity: 1,
      unitPriceRappen: 1990,
      grossRappen: 1990,
      discountRappen: 0,
      netRappen: 1990,
      vatCode: 'B',
    },
  ],
  discountRappen: 499,
  totalRappen: 6481,
  roundingRappen: -1,
  payableRappen: 6480,
  payment: 'cash',
  vat: [
    { code: 'A', rateBp: 810, grossRappen: 4491, vatRappen: 337 },
    { code: 'B', rateBp: 260, grossRappen: 1990, vatRappen: 50 },
  ],
};

describe('receipt mail', () => {
  it('renders the receipt in the chosen language with seller, VAT and payment', () => {
    const mail = receiptMail({ to: 'kunde@example.com', locale: 'de', receipt });
    expect(mail.to).toBe('kunde@example.com');
    expect(mail.subject).toBe('Beleg 2026-000001 – zero-7 GmbH');
    for (const part of [
      'UID CHE-123.456.789 MWST',
      'Beispielweg 1, 8000 Zürich',
      '2 × Body <rot> (A)',
      'MWST 8.1 %',
      'Bezahlt (Bar)',
      'Rundung',
      'Zentrale Kasse',
    ]) {
      expect(mail.text).toContain(part);
    }
    // 11:00 in Zurich (UTC+1 in December).
    expect(mail.text).toMatch(/11:00/);
    expect(mail.text).not.toContain('Bar erhalten');
    const cash = receiptMail({
      to: 'kunde@example.com',
      locale: 'de',
      receipt: { ...receipt, tenderedRappen: 10000, changeRappen: 10000 - receipt.payableRappen },
    }).text;
    expect(cash).toContain('Bar erhalten');
    expect(cash).toContain('Rückgeld');
    expect(receiptMail({ to: 'a@example.com', locale: 'fr', receipt }).subject).toBe(
      'Ticket 2026-000001 – zero-7 GmbH',
    );
  });

  it('escapes product names in the HTML part', () => {
    const { html } = receiptMail({ to: 'a@example.com', locale: 'en', receipt });
    expect(html).toContain('Body &lt;rot&gt;');
    expect(html).not.toContain('<rot>');
  });

  it('names counter-receipts and the original receipt, with negative amounts', () => {
    // Return of the book: the counter-receipt as the pos service builds it.
    const mail = receiptMail({
      to: 'a@example.com',
      locale: 'it',
      receipt: {
        ...receipt,
        kind: 'return',
        number: '2026-000002',
        originalNumber: '2026-000001',
        payment: 'card',
        lines: [
          {
            name: 'Buch',
            quantity: 1,
            unitPriceRappen: 1990,
            grossRappen: -1990,
            discountRappen: 0,
            netRappen: -1990,
            vatCode: 'B',
          },
        ],
        discountRappen: 0,
        totalRappen: -1990,
        roundingRappen: 0,
        payableRappen: -1990,
        vat: [{ code: 'B', rateBp: 260, grossRappen: -1990, vatRappen: -50 }],
      },
    });
    expect(mail.subject).toBe('Reso 2026-000002 – zero-7 GmbH');
    expect(mail.text).toContain('Scontrino originale: 2026-000001');
    expect(mail.text).toContain('Rimborsato (Carta)');
    expect(mail.text).toMatch(/1 × Buch \(B\)\s+CHF\s?-19\.90/);
    expect(mail.text).toMatch(/IVA 2\.6 %.*CHF\s?-0\.50/);
  });

  it('does not call a refused Stripe refund refunded', () => {
    const mail = receiptMail({
      to: 'a@example.com',
      locale: 'de',
      receipt: { ...receipt, kind: 'return', payment: 'card', refund: 'failed' },
    });
    expect(mail.text).toContain('Rückzahlung abgelehnt (Karte)');
    expect(mail.text).not.toContain('Zurückbezahlt');
  });

  it('prints the card data of a reader payment', () => {
    const mail = receiptMail({
      to: 'a@example.com',
      locale: 'de',
      receipt: {
        ...receipt,
        payment: 'card',
        card: {
          brand: 'visa',
          last4: '4242',
          application: 'Visa Credit',
          aid: 'A0000000031010',
          accountType: 'credit',
        },
      },
    });
    expect(mail.text).toContain('VISA **** 4242 (credit)');
    expect(mail.text).toContain('Visa Credit · AID A0000000031010');
  });

  it('shows no VAT for a seller without VAT number', () => {
    const mail = receiptMail({
      to: 'a@example.com',
      locale: 'de',
      receipt: {
        ...receipt,
        store: { name: 'zero-7' },
        lines: receipt.lines.map((l) => ({ ...l, vatCode: '' })),
        vat: [],
      },
    });
    expect(mail.text).not.toContain('MWST');
    expect(mail.text).toContain('2 × Body <rot>  ');
  });

  it('is selected by mailFor', () => {
    const event = createEvent('pos.receipt.emailed', 'pos', {
      to: 'a@example.com',
      locale: 'de',
      receipt,
    });
    expect(mailFor(event, {})?.kind).toBe('receipt');
  });
});
