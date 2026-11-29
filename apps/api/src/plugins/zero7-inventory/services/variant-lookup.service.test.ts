import type { ProductVariantService, RequestContext, TransactionalConnection } from '@vendure/core';
import { UserInputError } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';
import { VariantLookupService } from './variant-lookup.service';

const ctx = { channelId: 1 } as RequestContext;

type Row = { id: number; customFields: { gtin: string } };

function setup(matches: Row[]) {
  const queryBuilder = {
    select: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    getMany: vi.fn().mockResolvedValue(matches),
  };
  const connection = {
    getRepository: vi.fn().mockReturnValue({ createQueryBuilder: () => queryBuilder }),
  } as unknown as TransactionalConnection;
  const findOne = vi.fn(async (_ctx: RequestContext, id: number) => ({ id, name: 'Body Gr. 62' }));
  const service = new VariantLookupService(connection, {
    findOne,
  } as unknown as ProductVariantService);
  return { service, queryBuilder, findOne };
}

describe('VariantLookupService.findByGtin', () => {
  it('sucht mit allen Schreibweisen des Codes und lädt den Treffer über den Service', async () => {
    const { service, queryBuilder, findOne } = setup([
      { id: 7, customFields: { gtin: '0036000291452' } },
    ]);
    const variant = await service.findByGtin(ctx, ' 036000291452 ');
    expect(queryBuilder.where).toHaveBeenCalledWith(expect.stringContaining('IN (:...codes)'), {
      codes: ['036000291452', '0036000291452', '00036000291452'],
    });
    expect(queryBuilder.andWhere).toHaveBeenCalledWith('variant.deletedAt IS NULL');
    expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
      'variant.channels',
      'channel',
      expect.any(String),
      { channelId: 1 },
    );
    expect(findOne).toHaveBeenCalledWith(ctx, 7);
    expect(variant).toMatchObject({ id: 7 });
  });

  it('bevorzugt bei mehreren Schreibweisen die exakt gescannte, sonst die älteste Variante', async () => {
    const rows = [
      { id: 3, customFields: { gtin: '036000291452' } },
      { id: 9, customFields: { gtin: '0036000291452' } },
    ];
    await expect(setup(rows).service.findByGtin(ctx, '0036000291452')).resolves.toMatchObject({
      id: 9,
    });
    await expect(setup(rows).service.findByGtin(ctx, '00036000291452')).resolves.toMatchObject({
      id: 3,
    });
  });

  it('liefert undefined bei unbekanntem Code', async () => {
    const { service, findOne } = setup([]);
    await expect(service.findByGtin(ctx, '4006381333931')).resolves.toBeUndefined();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('lehnt ungültige Codes ab, ohne die Datenbank zu fragen', async () => {
    const { service, queryBuilder } = setup([]);
    await expect(service.findByGtin(ctx, '4006381333932')).rejects.toBeInstanceOf(UserInputError);
    expect(queryBuilder.getMany).not.toHaveBeenCalled();
  });
});
