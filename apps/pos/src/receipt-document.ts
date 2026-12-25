import type { ReceiptDocument } from '@zero7/contracts';
import { truncate, vatRegistered } from '@zero7/shared';
import { lineNet } from './receipt.js';
import type { Receipt } from './pos.service.js';

/** Seller details printed on every receipt (Swiss VAT law: name, address, UID). */
export type StoreInfo = ReceiptDocument['store'];

/** A, B, C, ...: VAT codes by rate, highest rate first (as on the VAT summary). */
function vatCodes(rates: readonly number[]): Map<number, string> {
  const sorted = [...new Set(rates)].sort((a, b) => b - a);
  return new Map(sorted.map((rate, i) => [rate, String.fromCharCode(65 + i)]));
}

/**
 * The printable and mailable receipt: amounts of counter-receipts are negative, the unit
 * price stays the list price; discounts per line are what the customer saved on it.
 */
export function receiptDocument(
  receipt: Receipt,
  store: StoreInfo,
  extra: { originalNumber?: string; register?: string; refund?: 'pending' | 'failed' } = {},
): ReceiptDocument {
  const sign = receipt.kind === 'sale' ? 1 : -1;
  const codes = vatCodes([
    ...receipt.vat.map((v) => v.rateBp),
    ...receipt.lines.map((l) => l.vatRateBp),
  ]);
  const signed = (amount: number) => (amount === 0 ? 0 : sign * amount);
  return {
    store: {
      name: store.name,
      ...(store.address && { address: store.address }),
      ...(store.uid && { uid: store.uid }),
      ...(store.phone && { phone: store.phone }),
      ...(store.email && { email: store.email }),
    },
    number: receipt.number,
    kind: receipt.kind,
    ...(extra.originalNumber && { originalNumber: extra.originalNumber }),
    createdAt: receipt.createdAt,
    ...(extra.register && { register: extra.register }),
    ...(receipt.card && { card: receipt.card }),
    ...(extra.refund && { refund: extra.refund }),
    lines: receipt.lines.map((l) => {
      const gross = l.unitPriceRappen * l.quantity;
      const net = lineNet(l);
      return {
        name: truncate(l.name, 200),
        quantity: l.quantity,
        unitPriceRappen: l.unitPriceRappen,
        grossRappen: signed(gross),
        discountRappen: signed(gross - net),
        netRappen: signed(net),
        vatCode: vatRegistered(store.uid) ? (codes.get(l.vatRateBp) ?? 'A') : '',
      };
    }),
    discountRappen: receipt.discountRappen,
    totalRappen: receipt.totalRappen,
    roundingRappen: receipt.roundingRappen,
    payableRappen: receipt.payableRappen,
    payment: receipt.payment,
    ...(receipt.tenderedRappen !== undefined && {
      tenderedRappen: receipt.tenderedRappen,
      changeRappen: receipt.tenderedRappen - receipt.payableRappen,
    }),
    // Without a VAT number no VAT may be shown (the seller is not registered).
    vat: vatRegistered(store.uid)
      ? receipt.vat.map((v) => ({ code: codes.get(v.rateBp) ?? 'A', ...v }))
      : [],
  };
}
