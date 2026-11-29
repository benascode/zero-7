import { Injectable } from '@nestjs/common';
// Kein «import type»: Nest braucht die Klassen zur Laufzeit für die Dependency Injection.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import {
  ProductVariant,
  ProductVariantService,
  TransactionalConnection,
  UserInputError,
  type RequestContext,
  type Translated,
} from '@vendure/core';
import { equivalentGtins } from '@zero7/shared';

/** Suche einer Variante über ihren Strichcode (Scan-Erfassung, Spezifikation Phase 2, Abschnitt 5.1). */
@Injectable()
export class VariantLookupService {
  constructor(
    private readonly connection: TransactionalConnection,
    private readonly productVariantService: ProductVariantService,
  ) {}

  /**
   * Findet die Variante zum Code, auch wenn er in einer anderen Schreibweise gespeichert ist
   * (UPC-A ↔ EAN-13 mit führender Null). `undefined` = unbekannter Code.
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
    // Die Eindeutigkeit in der Datenbank gilt pro Schreibweise. Sind ausnahmsweise mehrere
    // Schreibweisen desselben Codes vergeben, gewinnt die exakt gescannte, sonst die älteste Variante.
    const gtinOf = (variant: ProductVariant) => (variant.customFields as { gtin?: string }).gtin;
    const match = matches.find((variant) => gtinOf(variant) === code) ?? matches[0];
    if (!match) return undefined;
    // Über den Service laden: Übersetzungen und Preise wie in der übrigen API
    return this.productVariantService.findOne(ctx, match.id);
  }

  /**
   * Ob der Code in irgendeiner Schreibweise schon vergeben ist. Zählt auch gelöschte Varianten:
   * Vendure löscht nur logisch, der Code bleibt in der Datenbank belegt.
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
