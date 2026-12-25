import type { Discount } from '@zero7/shared';
import { ApiError } from './client';
import { msg } from '../translate';

/** Pos service (ADR-0008) under the till's own origin: same-origin session cookie, no CORS. */
const POS_URL: string = import.meta.env.VITE_POS_API_URL ?? '/pos';

export type PaymentMethod = 'cash' | 'card' | 'twint';
const PAYMENT_METHODS: ReadonlySet<PaymentMethod> = new Set(['cash', 'card', 'twint']);

export interface Register {
  id: string;
  name: string;
  cashDrawer: boolean;
  /** A Stripe Terminal reader is connected (card payments through Stripe). */
  cardReader?: boolean;
}

/** Device binding (spec A2): sent by the pos service when this device is not the register. */
const DEVICE_MESSAGES = new Set([
  'this device is not paired with a register',
  'this device is not paired with the register',
]);

export type ReceiptKind = 'sale' | 'storno' | 'return';

export interface Receipt {
  id: string;
  number: string;
  payableRappen: number;
  /** Cash sales: the amount handed over. */
  tenderedRappen?: number;
  roundingRappen: number;
  /** Counter-receipts: the payment method the money goes back with. */
  payment?: PaymentMethod;
  /** Counter-receipts of Stripe payments: the state of the refund at Stripe. */
  refundStatus?: 'pending' | 'succeeded' | 'failed';
}

/** A receipt of the open session, as listed for storno. */
export interface SessionReceipt {
  id: string;
  number: string;
  kind: ReceiptKind;
  payment: PaymentMethod;
  totalRappen: number;
  payableRappen: number;
  createdAt: string;
  stornoed: boolean;
  returned: boolean;
}

/** A sale as the return dialog sees it: per line what is left and what went back. */
export interface Refundable {
  number: string;
  payment: PaymentMethod;
  createdAt: string;
  lines: {
    variantId: string;
    name: string;
    quantity: number;
    netRappen: number;
    left: number;
    refundedRappen: number;
  }[];
  stornoed: boolean;
  refunded: { totalRappen: number; payableRappen: number };
}

export interface RefundRequest {
  id: string;
  kind: 'storno' | 'return';
  sessionId: string;
  originalNumber: string;
  lines?: { variantId: string; quantity: number }[];
  reason: string;
  expectedTotalRappen: number;
  expectedPayableRappen: number;
}

export interface ClosingReport {
  receipts: number;
  refunds?: number;
  discountRappen?: number;
  byPayment: Record<PaymentMethod, number>;
  expectedCashRappen: number;
  countedCashRappen: number;
  differenceRappen: number;
}

/** Business messages of the pos service, shown in German at the till. */
const MESSAGES: ReadonlyMap<string, string> = new Map([
  ['cash is only accepted at the central register', msg('Bargeld nur an der zentralen Kasse')],
  ['register already has an open session', msg('Diese Kasse ist bereits geöffnet')],
  ['session is closed', msg('Die Kasse ist geschlossen')],
  ['close the register first', msg('Zuerst die Kasse schliessen')],
  ['count the cash in the drawer first', msg('Zuerst das Bargeld in der Schublade zählen')],
  ['the expected cash has changed', msg('Der Sollbetrag hat sich geändert – bitte neu zählen')],
  ['session is already closed', msg('Die Kasse ist bereits geschlossen')],
  ['only the central register has a cash float', msg('Wechselgeld nur an der zentralen Kasse')],
  ['only the central register counts cash', msg('Bargeld wird nur an der zentralen Kasse gezählt')],
  ['there is already a central register', msg('Es gibt bereits eine zentrale Kasse')],
  ['register name already exists', msg('Diesen Namen gibt es schon')],
  ['prices have changed', msg('Preise haben sich geändert – Verkauf abbrechen und neu scannen')],
  ['receipt id already used', msg('Dieser Verkauf wurde bereits anders gebucht')],
  ['quantity too high', msg('Menge zu gross')],
  ['receipt total too high', msg('Betrag zu gross')],
  ['pairing code invalid or expired', msg('Code ungültig oder abgelaufen – neuen Code anfordern')],
  ['cash handed over is less than the amount due', msg('Erhaltener Betrag kleiner als der Betrag')],
  ['cash handed over is too much', msg('Erhaltener Betrag zu gross')],
  ['a discount needs a reason', msg('Rabatt nur mit Grund')],
  [
    'discount above the limit needs store management',
    msg('Rabatt über der Grenze – nur durch die Filialleitung'),
  ],
  ['discount higher than the amount', msg('Rabatt höher als der Betrag')],
  ['a refund needs a reason', msg('Rückerstattung nur mit Grund')],
  ['receipt not found', msg('Beleg nicht gefunden')],
  ['receipt is already cancelled', msg('Beleg ist bereits storniert')],
  [
    'only receipts of the open session can be cancelled',
    msg('Nur Belege der offenen Kasse können storniert werden – sonst Retoure'),
  ],
  [
    'receipt has returns; return the rest instead',
    msg('Beleg hat bereits Retouren – den Rest als Retoure erfassen'),
  ],
  ['cash refunds only at the central register', msg('Bargeld zurück nur an der zentralen Kasse')],
  ['article not on the receipt', msg('Artikel nicht auf dem Beleg')],
  ['too many e-mails for this receipt', msg('Zu viele E-Mails für diesen Beleg')],
  ['card payments are not configured', msg('Kartenzahlung ist nicht eingerichtet')],
  ['no card reader at this register', msg('An dieser Kasse ist kein Kartenleser verbunden')],
  ['card reader is busy', msg('Der Kartenleser ist gerade beschäftigt – nochmals versuchen')],
  ['payment not completed', msg('Zahlung nicht abgeschlossen')],
  ['payment not found', msg('Zahlung nicht gefunden')],
  ['payment amount does not match', msg('Zahlungsbetrag stimmt nicht')],
  ['payment is for another receipt', msg('Zahlung gehört zu einem anderen Beleg')],
  ['refund refused by the payment provider', msg('Rückzahlung vom Zahlungsanbieter abgelehnt')],
  ['a registration code is needed', msg('Registrierungscode des Kartenlesers fehlt')],
  ['payment is still running', msg('Die Zahlung läuft noch')],
  [
    'a card payment is still running',
    msg('Eine Kartenzahlung läuft noch – zuerst abschliessen oder abbrechen'),
  ],
  [
    'card payments run through the payment provider',
    msg('Karte und TWINT laufen über den Zahlungsanbieter'),
  ],
  ['TWINT needs POS_PUBLIC_URL', msg('TWINT ist nicht eingerichtet (POS_PUBLIC_URL)')],
  ['payment was refunded', msg('Zahlung wurde zurückerstattet')],
  [
    'a discounted article can only be on one line',
    msg('Ein rabattierter Artikel darf nur auf einer Zeile stehen'),
  ],
  ['more than is left to return', msg('Mehr als noch zurückgegeben werden kann')],
  ['refund amount has changed', msg('Betrag hat sich geändert – Beleg neu laden')],
  ['invalid input', msg('Ungültige Eingabe')],
  ['session not found', msg('Kassensitzung nicht gefunden – neu laden')],
  ['register not found', msg('Kasse nicht gefunden')],
]);

/** Maps an HTTP answer of the pos service to data or an ApiError (testable without fetch). */
export function parsePosResponse<T>(status: number, body: unknown): T {
  return parseServiceResponse<T>(status, body, MESSAGES);
}

/**
 * Maps an HTTP answer of a service (pos, inventory) to data or an ApiError; `messages`
 * translates the service's business messages for display.
 */
export function parseServiceResponse<T>(
  status: number,
  body: unknown,
  messages: ReadonlyMap<string, string>,
): T {
  const message = (body as { message?: unknown } | null | undefined)?.message;
  if (status === 403 && typeof message === 'string' && DEVICE_MESSAGES.has(message)) {
    throw new ApiError(msg('Dieses Gerät ist nicht mit dieser Kasse gekoppelt'), 'forbidden');
  }
  if (status === 401 || status === 403) {
    throw new ApiError(msg('Nicht angemeldet oder keine Berechtigung'), 'forbidden');
  }
  // A rejection only with the service's own JSON answer: an empty or HTML answer (proxy)
  // is ambiguous, so a sent payment stays pending. So is a 404 the service does not know
  // as its own (no such route on an older replica during an update).
  if (
    (status === 409 ||
      status === 422 ||
      status === 400 ||
      (status === 404 && typeof message === 'string' && messages.has(message))) &&
    typeof message === 'string'
  ) {
    const text =
      messages.get(message) ?? message.replace(/^unknown variant .*/, msg('Artikel unbekannt'));
    throw new ApiError(text, 'input', undefined, messages.has(message));
  }
  if (status < 200 || status >= 300) {
    throw new ApiError(msg('Fehler auf dem Server ({status})'), 'server', {
      status,
    });
  }
  return body as T;
}

async function call<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${POS_URL}${path}`, {
      method: init?.method ?? 'GET',
      credentials: 'include',
      headers: init ? { 'Content-Type': 'application/json' } : undefined,
      body: init ? JSON.stringify(init.body) : undefined,
    });
    body = response.status === 204 ? null : await response.json().catch(() => undefined);
  } catch {
    throw new ApiError(msg('Keine Verbindung zum Server'), 'network');
  }
  return parsePosResponse<T>(response.status, body);
}

/** A register as store management sees it. */
export interface ManagedRegister extends Register {
  location: 'shop' | 'storeroom';
  /** A device is paired with the register (spec A2). */
  paired: boolean;
}

export const fetchRegisters = () => call<ManagedRegister[]>('/registers');

/** A new register (store management); the central one is the only one with a cash drawer. */
export const createRegister = (input: {
  name: string;
  cashDrawer: boolean;
  location: ManagedRegister['location'];
}) => call<ManagedRegister>('/registers', { method: 'POST', body: input });

/** A one-time pairing code for a register (store management, 15 minutes). */
export const createPairing = (registerId: string) =>
  call<{ code: string; expiresAt: string }>(
    `/registers/${encodeURIComponent(registerId)}/pairing`,
    { method: 'POST', body: {} },
  );

/** The register this device is paired with, or null (spec A2). */
export const fetchDevice = async () =>
  // The service answers "not paired" with an empty body.
  (await call<Register | null | undefined>('/device')) ?? null;

/** Pairs this device with a register; the code comes from the store manager. */
export const pairDevice = (code: string) =>
  call<Register>('/device/pair', { method: 'POST', body: { code } });

/** The open session of this device's register. */
export const fetchCurrentSession = () =>
  call<{ id: string; openedAt: string } | null>('/sessions/current');

export const openSession = (registerId: string, openingFloatRappen: number) =>
  call<{ id: string }>('/sessions', {
    method: 'POST',
    body: { registerId, openingFloatRappen },
  });

/**
 * Closes the session; the central register sends the counted cash (required there) and the
 * expected cash shown, which the service checks against its own.
 */
export const closeSession = (
  sessionId: string,
  countedCashRappen?: number,
  expectedCashRappen?: number,
) =>
  call<ClosingReport>(`/sessions/${encodeURIComponent(sessionId)}/close`, {
    method: 'POST',
    body: { countedCashRappen, expectedCashRappen },
  });

/** What the drawer should hold before it is counted. */
export interface SessionCash {
  openingFloatRappen: number;
  cashRappen: number;
  expectedCashRappen: number;
}

export const fetchSessionCash = (sessionId: string) =>
  call<SessionCash>(`/sessions/${encodeURIComponent(sessionId)}/cash`);

/** A sale found by number prefix (any register), newest first. */
export interface FoundReceipt {
  number: string;
  payment: PaymentMethod;
  payableRappen: number;
  createdAt: string;
  registerName: string;
}

export const findReceipts = (prefix: string, limit = 20) =>
  call<FoundReceipt[]>(
    `/receipts?${new URLSearchParams({ q: prefix, limit: String(limit) }).toString()}`,
  );

/** Store management releases this device from its register (then pair it anew). */
export const unpairDevice = () => call<null>('/device/unpair', { method: 'POST', body: {} });

export const fetchSessionReceipts = (sessionId: string) =>
  call<SessionReceipt[]>(`/sessions/${encodeURIComponent(sessionId)}/receipts`);

export const fetchRefundable = (number: string) =>
  call<Refundable>(`/receipts/${encodeURIComponent(number)}/refundable`);

/** A receipt as printed and mailed (pos service, receipt-document.ts); amounts signed. */
export interface ReceiptDocument {
  store: { name: string; address?: string; uid?: string; phone?: string; email?: string };
  number: string;
  kind: ReceiptKind;
  originalNumber?: string;
  createdAt: string;
  register?: string;
  lines: {
    name: string;
    quantity: number;
    unitPriceRappen: number;
    grossRappen: number;
    discountRappen: number;
    netRappen: number;
    vatCode: string;
  }[];
  discountRappen: number;
  totalRappen: number;
  roundingRappen: number;
  payableRappen: number;
  payment: PaymentMethod;
  /** Cash sales: the amount handed over and the change. */
  tenderedRappen?: number;
  changeRappen?: number;
  /** Counter-receipts of Stripe payments: refund still pending or refused. */
  refund?: 'pending' | 'failed';
  /** Card on a reader: brand, last digits and EMV data for the receipt. */
  card?: { brand: string; last4: string; application?: string; aid?: string; accountType?: string };
  vat: { code: string; rateBp: number; grossRappen: number; vatRappen: number }[];
}

export const fetchReceiptDocument = (number: string) =>
  call<ReceiptDocument>(`/receipts/${encodeURIComponent(number)}/document`);

/** The id is created once per address: a retry after a lost answer sends one mail. */
export const emailReceipt = (number: string, id: string, to: string, locale: string) =>
  call<null>(`/receipts/${encodeURIComponent(number)}/email`, {
    method: 'POST',
    body: { id, to, locale },
  });

export interface PosSettings {
  discountLimitPercent: number;
  /** stripe: card on the register's reader, TWINT by QR code; external: booked as paid. */
  cardPayments?: 'stripe' | 'external';
  /** Stripe test keys: simulated reader and test cards. */
  testMode?: boolean;
}

export const fetchSettings = () => call<PosSettings>('/settings');

/** A card or TWINT payment through Stripe while it runs (the till polls it). */
export interface PaymentState {
  receiptId: string;
  method: 'card' | 'twint';
  amountRappen: number;
  status: 'pending' | 'succeeded' | 'failed';
  /** TWINT: Stripe's payment page, shown as QR code. */
  qrUrl?: string;
  /** Card: the reader is not working on this payment (send it again). */
  readerIdle?: boolean;
  error?: string;
  /** Succeeded: the receipt the pos service booked. */
  receipt?: { number: string; payableRappen: number };
}

export type SaleRequest = Parameters<typeof createReceipt>[0];

/** Starts the payment of a sale; the same receipt id returns the running payment. */
export const startPayment = (input: SaleRequest) =>
  call<PaymentState>('/payments', { method: 'POST', body: input });

export const fetchPayment = (receiptId: string) =>
  call<PaymentState>(`/payments/${encodeURIComponent(receiptId)}`);

export const cancelPayment = (receiptId: string) =>
  call<PaymentState>(`/payments/${encodeURIComponent(receiptId)}/cancel`, {
    method: 'POST',
    body: {},
  });

export const retryReader = (receiptId: string) =>
  call<PaymentState>(`/payments/${encodeURIComponent(receiptId)}/reader`, {
    method: 'POST',
    body: {},
  });

/** Test mode: a test card on the simulated reader. */
export const presentTestCard = (receiptId: string, outcome: 'approve' | 'decline') =>
  call<PaymentState>(`/payments/${encodeURIComponent(receiptId)}/test-card`, {
    method: 'POST',
    body: { outcome },
  });

/** Store management: connects a Stripe Terminal reader to a register. */
export const connectReader = (registerId: string, registrationCode?: string) =>
  call<ManagedRegister>(`/registers/${encodeURIComponent(registerId)}/reader`, {
    method: 'POST',
    body: registrationCode ? { registrationCode } : {},
  });

/** Storno or return; the id is created once per attempt, a retry cannot refund twice. */
export async function createRefund(input: RefundRequest): Promise<Receipt> {
  const receipt = await call<unknown>('/refunds', { method: 'POST', body: input });
  // The cashier pays out by this answer: it must name the method and pay nothing in.
  if (
    !isReceiptOf(receipt, input.id) ||
    !PAYMENT_METHODS.has(receipt.payment as PaymentMethod) ||
    receipt.payableRappen > 0
  ) {
    throw new ApiError(msg('Antwort des Servers unvollständig'), 'server');
  }
  return receipt;
}

/**
 * The id is created once per sale: a retry after a timeout cannot sell twice. An answer
 * that is not the receipt of this sale (cut off, proxy page) counts as an unknown outcome.
 */
export async function createReceipt(input: {
  id: string;
  sessionId: string;
  payment: PaymentMethod;
  expectedTotalRappen: number;
  lines: { variantId: string; quantity: number; discount?: Discount }[];
  discount?: Discount;
  reason?: string;
  /** Cash: the amount handed over. */
  tenderedRappen?: number;
}): Promise<Receipt> {
  const receipt = await call<unknown>('/receipts', { method: 'POST', body: input });
  if (!isReceiptOf(receipt, input.id)) {
    throw new ApiError(msg('Antwort des Servers unvollständig'), 'server');
  }
  return receipt;
}

export function isReceiptOf(value: unknown, id: string): value is Receipt {
  const r = value as Partial<Receipt> | null | undefined;
  return (
    !!r &&
    r.id === id &&
    typeof r.number === 'string' &&
    Number.isSafeInteger(r.payableRappen) &&
    Number.isSafeInteger(r.roundingRappen) &&
    (r.tenderedRappen === undefined || Number.isSafeInteger(r.tenderedRappen))
  );
}

/** The closings and corrections of a day for the books. */
export interface Bookkeeping {
  entries: {
    kind: 'session' | 'correction';
    id: string;
    /** Register of a closing, receipt number of a correction. */
    label: string;
    at: string;
    amountRappen: number;
    /** A Stripe refund of the session has no answer yet. */
    waiting?: boolean;
  }[];
}

/** The closings and corrections from one day to another, both included. */
export const fetchBookkeeping = (from: string, to: string = from) =>
  call<Bookkeeping>(
    `/bookkeeping/entries?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

/** Download of the entries from one day to another, both included (the browser sends the session cookie). */
export const bookkeepingCsvUrl = (from: string, to: string) =>
  `${POS_URL}/bookkeeping/csv?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
