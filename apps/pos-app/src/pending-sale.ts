import type { PaymentMethod } from './api/pos';
import type { Discount } from '@zero7/shared';
import type { CartLine } from './cart';

/**
 * A sale whose payment was sent but whose outcome is unknown (timeout, lost
 * connection, reload). It is kept on the device and only sent again with the same
 * id, so the pos service either confirms the stored receipt or books it once.
 */
export interface PendingSale {
  id: string;
  sessionId: string;
  payment: PaymentMethod;
  lines: CartLine[];
  /** Discount on the whole receipt and the reason for any discount. */
  discount?: Discount;
  reason?: string;
  /** Cash: the amount handed over (for the change on the receipt, also after a reload). */
  tenderedRappen?: number;
}

const KEY = 'zero7.pos.pendingSale';

export function loadPendingSale(
  storage: Pick<Storage, 'getItem'> = localStorage,
): PendingSale | null {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? 'null') as PendingSale | null;
    return value && typeof value.id === 'string' && Array.isArray(value.lines) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Stores a sale before it is sent. Refuses (returns false) while another sale is still
 * unresolved, e.g. from a second tab of the till: one unknown payment at a time.
 */
export function savePendingSale(
  sale: PendingSale,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): boolean {
  const stored = loadPendingSale(storage);
  if (stored && stored.id !== sale.id) return false;
  storage.setItem(KEY, JSON.stringify(sale));
  return true;
}

/** The part of the Web Locks API used here (absent in old browsers and in tests). */
export interface Locks {
  request<T>(name: string, callback: () => Promise<T> | T): Promise<T>;
}

/**
 * savePendingSale under a lock shared by all tabs of the till: localStorage itself does
 * not make the read and the write one step, so two tabs could otherwise both claim it.
 */
export async function claimPendingSale(
  sale: PendingSale,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
  locks: Locks | undefined = globalThis.navigator?.locks,
): Promise<boolean> {
  if (!locks) return savePendingSale(sale, storage);
  return locks.request(KEY, () => savePendingSale(sale, storage));
}

/** Removes the sale once its outcome is known; never a different (newer) one. */
export function clearPendingSale(
  id: string,
  storage: Pick<Storage, 'getItem' | 'removeItem'> = localStorage,
): void {
  if (loadPendingSale(storage)?.id === id) storage.removeItem(KEY);
}
