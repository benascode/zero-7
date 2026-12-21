import { Injectable } from '@nestjs/common';
import {
  ProductVariant,
  ProductVariantService,
  TransactionalConnection,
  UserInputError,
  type RequestContext,
  type Translated,
} from '@vendure/core';
import { equivalentGtins } from '@zero7/shared';

/** Looks up a variant by its barcode (scan capture, specification phase 2, section 5.1). */
@Injectable()
export class VariantLookupService {
  constructor(
    private readonly connection: TransactionalConnection,
    private readonly productVariantService: ProductVariantService,
  ) {}

  /**
   * Finds the variant of a code, also when it is stored in another spelling (UPC-A ↔ EAN-13 with
   * a leading zero). `undefined` = unknown code.
   */
  async findByGtin(
    ctx: RequestContext,
    input: string,
  ): Promise<Translated<ProductVariant> | undefined> {
    const code = input.trim();
    const codes = equivalentGtins(code);
    if (codes.length === 0) {
      throw new UserInputError('Ungültiger Strichcode: Länge oder Prüfziffer stimmt nicht');
    }
    const matches = await this.connection
      .getRepository(ctx, ProductVariant)
      .createQueryBuilder('variant')
      .select(['variant.id', 'variant.customFields.gtin'])
      .innerJoin('variant.channels', 'channel', 'channel.id = :channelId', {
        channelId: ctx.channelId,
      })
      .where('variant.customFields.gtin IN (:...codes)', { codes })
      .andWhere('variant.deletedAt IS NULL')
      .orderBy('variant.id', 'ASC')
      .getMany();
    // The database is unique per spelling. If several spellings of one code are in use, the
    // exactly scanned one wins, else the oldest variant.
    const gtinOf = (variant: ProductVariant) => (variant.customFields as { gtin?: string }).gtin;
    const match = matches.find((variant) => gtinOf(variant) === code) ?? matches[0];
    if (!match) return undefined;
    // Load through the service: translations and prices as in the rest of the API
    return this.productVariantService.findOne(ctx, match.id);
  }

  /**
   * Whether the code is used in any spelling. Counts deleted variants too: Vendure deletes only
   * logically, so the code stays taken in the database.
   */
  async isGtinTaken(ctx: RequestContext, gtin: string): Promise<boolean> {
    const codes = equivalentGtins(gtin);
    if (codes.length === 0) return false;
    const count = await this.connection
      .getRepository(ctx, ProductVariant)
      .createQueryBuilder('variant')
      .where('variant.customFields.gtin IN (:...codes)', { codes })
      .getCount();
    return count > 0;
  }
}
