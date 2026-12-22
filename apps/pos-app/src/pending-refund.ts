import type { RefundRequest } from './api/pos';
import type { Locks } from './pending-sale';

/**
 * A storno or return that was sent but whose outcome is unknown (timeout, lost
 * connection, reload). Like a pending sale it is kept on the device and only sent again
 * unchanged, so the pos service either confirms the stored counter-receipt or books it
 * once: a lost answer never leads to a second refund. It belongs to the register it was
 * made at: after pairing the device with another register it no longer blocks that one.
 */
const KEY = 'zero7.pos.pendingRefund';

interface Stored {
  registerId: string;
  request: RefundRequest;
}

function read(storage: Pick<Storage, 'getItem'>): Stored | null {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? 'null') as Stored | null;
    return value &&
      typeof value.registerId === 'string' &&
      typeof value.request?.id === 'string' &&
      typeof value.request.originalNumber === 'string'
      ? value
      : null;
  } catch {
    return null;
  }
}

/** The unresolved refund of this register, if any. */
export function loadPendingRefund(
  registerId: string,
  storage: Pick<Storage, 'getItem'> = localStorage,
): RefundRequest | null {
  const stored = read(storage);
  return stored?.registerId === registerId ? stored.request : null;
}

/**
 * Stores a refund before it is sent. Refuses (false) while another one is unresolved, and
 * a retry (`retry`) once its entry is gone: another tab has settled it meanwhile.
 */
export function savePendingRefund(
  registerId: string,
  refund: RefundRequest,
  retry = false,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): boolean {
  const stored = read(storage);
  if (stored && stored.request.id !== refund.id) return false;
  if (retry && !stored) return false;
  storage.setItem(KEY, JSON.stringify({ registerId, request: refund } satisfies Stored));
  return true;
}

/** savePendingRefund under a lock shared by all tabs of the till (see claimPendingSale). */
export async function claimPendingRefund(
  registerId: string,
  refund: RefundRequest,
  retry = false,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
  locks: Locks | undefined = globalThis.navigator?.locks,
): Promise<boolean> {
  if (!locks) return savePendingRefund(registerId, refund, retry, storage);
  return locks.request(KEY, () => savePendingRefund(registerId, refund, retry, storage));
}

/** Removes the refund once its outcome is known; never a different (newer) one. */
export function clearPendingRefund(
  id: string,
  storage: Pick<Storage, 'getItem' | 'removeItem'> = localStorage,
): void {
  if (read(storage)?.request.id === id) storage.removeItem(KEY);
}

/** Storage key, for listening to changes made by other tabs. */
export const PENDING_REFUND_KEY = KEY;
