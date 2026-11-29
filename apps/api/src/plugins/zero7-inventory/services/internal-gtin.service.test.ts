import type { RequestContext, TransactionalConnection } from '@vendure/core';
import { isInternalGtin } from '@zero7/shared';
import { describe, expect, it, vi } from 'vitest';
import { InternalGtinService } from './internal-gtin.service';
import type { VariantLookupService } from './variant-lookup.service';

const ctx = {} as RequestContext;

function setup(taken: string[] = []) {
  let seq = 0;
  const query = vi.fn(async () => [{ seq: String(++seq) }]);
  const connection = {
    rawConnection: { options: { schema: 'zero7' } },
    getRepository: () => ({ query }),
  } as unknown as TransactionalConnection;
  const lookup = {
    isGtinTaken: vi.fn(async (_ctx: RequestContext, gtin: string) => taken.includes(gtin)),
  } as unknown as VariantLookupService;
  return { service: new InternalGtinService(connection, lookup), query };
}

describe('InternalGtinService.next', () => {
  it('vergibt fortlaufende eigene EAN-13 aus der Sequenz', async () => {
    const { service } = setup();
    const first = await service.next(ctx);
    expect(first).toBe('2100000000012');
    expect(isInternalGtin(first)).toBe(true);
    await expect(service.next(ctx)).resolves.toBe('2100000000029');
  });

  it('liest die Sequenz im konfigurierten Schema', async () => {
    const { service, query } = setup();
    await service.next(ctx);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('nextval'), [
      '"zero7"."zero7_internal_gtin_seq"',
    ]);
  });

  it('überspringt Codes, die schon vergeben sind', async () => {
    const { service, query } = setup(['2100000000012', '2100000000029']);
    await expect(service.next(ctx)).resolves.toBe('2100000000036');
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('gibt auf, statt endlos zu suchen', async () => {
    const lookup = { isGtinTaken: async () => true } as unknown as VariantLookupService;
    const connection = {
      rawConnection: { options: {} },
      getRepository: () => ({ query: async () => [{ seq: '1' }] }),
    } as unknown as TransactionalConnection;
    await expect(new InternalGtinService(connection, lookup).next(ctx)).rejects.toThrow(
      'Kein freier eigener Strichcode',
    );
  });
});
