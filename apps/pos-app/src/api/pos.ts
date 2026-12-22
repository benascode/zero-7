import { ApiError } from './client';
import { msg } from '../translate';

/** Pos service (ADR-0008) under the till's own origin: same-origin session cookie, no CORS. */
const POS_URL: string = import.meta.env.VITE_POS_API_URL ?? '/pos';

export type PaymentMethod = 'cash' | 'card' | 'twint';

export interface Register {
  id: string;
  name: string;
  cashDrawer: boolean;
}

/** Device binding (spec A2): sent by the pos service when this device is not the register. */
const DEVICE_MESSAGES = new Set([
  'this device is not paired with a register',
  'this device is not paired with the register',
]);

export interface Receipt {
  id: string;
  number: string;
  payableRappen: number;
  roundingRappen: number;
}

export interface ClosingReport {
  receipts: number;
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
  // is ambiguous, so a sent payment stays pending.
  if (
    (status === 409 || status === 422 || status === 400 || status === 404) &&
    typeof message === 'string'
  ) {
    const text =
      messages.get(message) ?? message.replace(/^unknown variant .*/, msg('Artikel unbekannt'));
    throw new ApiError(text, 'input');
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

export const closeSession = (sessionId: string, countedCashRappen: number) =>
  call<ClosingReport>(`/sessions/${encodeURIComponent(sessionId)}/close`, {
    method: 'POST',
    body: { countedCashRappen },
  });

/**
 * The id is created once per sale: a retry after a timeout cannot sell twice. An answer
 * that is not the receipt of this sale (cut off, proxy page) counts as an unknown outcome.
 */
export async function createReceipt(input: {
  id: string;
  sessionId: string;
  payment: PaymentMethod;
  expectedTotalRappen: number;
  lines: { variantId: string; quantity: number }[];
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
    Number.isSafeInteger(r.roundingRappen)
  );
}
