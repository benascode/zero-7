import { createHash } from 'node:crypto';

/** Kinds of entries in the cash journal (append-only). */
export type JournalKind =
  'session-opened' | 'receipt' | 'session-closed' | 'device-paired' | 'device-unpaired';

/** JSON with sorted keys, so the hash does not depend on property order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Hash of a journal entry, chained to the previous one: changing or removing any entry
 * breaks every later hash (tamper evidence on top of the database triggers).
 */
export function entryHash(
  previousHash: string,
  entry: { seq: number; kind: JournalKind; at: string; payload: unknown },
): string {
  return createHash('sha256')
    .update(previousHash)
    .update('\n')
    .update(canonicalJson(entry))
    .digest('hex');
}

/** Hash before the first entry. */
export const GENESIS_HASH = '0'.repeat(64);

/** Verifies a chain of entries in seq order; returns the first broken seq, or undefined. */
export function verifyChain(
  entries: readonly {
    seq: number;
    kind: JournalKind;
    at: string;
    payload: unknown;
    hash: string;
  }[],
): number | undefined {
  let previous = GENESIS_HASH;
  for (const e of entries) {
    const expected = entryHash(previous, {
      seq: e.seq,
      kind: e.kind,
      at: e.at,
      payload: e.payload,
    });
    if (expected !== e.hash) {
      return e.seq;
    }
    previous = e.hash;
  }
  return undefined;
}
