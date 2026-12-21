import { rappen } from '@zero7/shared';
import { describe, expect, it } from 'vitest';
import {
  claimPendingSale,
  clearPendingSale,
  loadPendingSale,
  savePendingSale,
  type PendingSale,
} from './pending-sale';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const sale: PendingSale = {
  id: '6f1c2a40-0000-4000-8000-000000000001',
  sessionId: '6f1c2a40-0000-4000-8000-000000000002',
  payment: 'card',
  lines: [{ variantId: '12', name: 'Body', variant: '62', unitPrice: rappen(2490), qty: 2 }],
};

describe('pending sale', () => {
  it('survives a reload and is removed once resolved', () => {
    const storage = memory();
    expect(loadPendingSale(storage)).toBeNull();
    expect(savePendingSale(sale, storage)).toBe(true);
    expect(loadPendingSale(storage)).toEqual(sale);
    clearPendingSale(sale.id, storage);
    expect(loadPendingSale(storage)).toBeNull();
  });

  it('keeps an unresolved sale of another tab', () => {
    const storage = memory();
    savePendingSale(sale, storage);
    const other = { ...sale, id: '6f1c2a40-0000-4000-8000-000000000009' };
    expect(savePendingSale(other, storage)).toBe(false);
    clearPendingSale(other.id, storage);
    expect(loadPendingSale(storage)).toEqual(sale);
  });

  it('ignores broken entries', () => {
    const storage = memory();
    storage.setItem('zero7.pos.pendingSale', '{not json');
    expect(loadPendingSale(storage)).toBeNull();
    storage.setItem('zero7.pos.pendingSale', '{"id":1}');
    expect(loadPendingSale(storage)).toBeNull();
  });

  it('claims under the shared lock of all tabs', async () => {
    const storage = memory();
    const names: string[] = [];
    const locks = {
      request: <T>(name: string, cb: () => Promise<T> | T) => {
        names.push(name);
        return Promise.resolve(cb());
      },
    };
    expect(await claimPendingSale(sale, storage, locks)).toBe(true);
    expect(await claimPendingSale({ ...sale, id: 'other' }, storage, locks)).toBe(false);
    expect(names).toEqual(['zero7.pos.pendingSale', 'zero7.pos.pendingSale']);
  });
});
