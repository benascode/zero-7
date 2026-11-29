import { Injectable } from '@nestjs/common';
// Kein «import type»: Nest braucht die Klassen zur Laufzeit für die Dependency Injection.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import {
  ChannelService,
  FacetValue,
  idsAreEqual,
  LanguageCode,
  Product,
  ProductOptionGroupService,
  ProductOptionService,
  ProductService,
  ProductVariantService,
  TaxCategoryService,
  TransactionalConnection,
  UserInputError,
  type ID,
  type ProductOptionGroup,
  type ProductVariant,
  type RequestContext,
  type Translated,
} from '@vendure/core';
import { normalizeCaptureInput, optionCode, optionKey } from './capture-input';
import type { CaptureData, CaptureProductInput } from './capture-input';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { InternalGtinService } from './internal-gtin.service';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { VariantLookupService } from './variant-lookup.service';

const lang = LanguageCode.de;

/** Facette, aus deren Werten die Kategorien (Collections) gebildet werden. */
const CATEGORY_FACET_CODE = 'category';
/** Steuerkategorie, wenn weder eine gewählt noch eine als Standard markiert ist. */
const FALLBACK_TAX_CATEGORY = 'Normalsatz';

/** Die zwei Optionsgruppen der Kurzerfassung. */
const OPTION_KINDS = [
  { kind: 'size', label: 'Grösse' },
  { kind: 'color', label: 'Farbe' },
] as const;
type OptionKind = (typeof OPTION_KINDS)[number]['kind'];

const valueOf = (data: CaptureData, kind: OptionKind) => (kind === 'size' ? data.size : data.color);

/** Erkennt die Gruppe am Code: «size» (Kurzerfassung) oder «<artikel>-size» (Dashboard). */
function kindOf(group: ProductOptionGroup): OptionKind | undefined {
  return OPTION_KINDS.find(({ kind }) => group.code === kind || group.code.endsWith(`-${kind}`))
    ?.kind;
}

/**
 * Kurzerfassung (Spezifikation Phase 2, Abschnitt 5.1): legt einen Artikel mit einer Variante an
 * oder hängt eine weitere Variante an einen bestehenden Artikel.
 *
 * Der Artikel entsteht nur im Standardkanal und ist damit ein Entwurf (ADR-0007): an der Kasse
 * verkaufbar, im Onlineshop erst nach der Freigabe sichtbar.
 */
@Injectable()
export class ProductCaptureService {
  constructor(
    private readonly connection: TransactionalConnection,
    private readonly channelService: ChannelService,
    private readonly productService: ProductService,
    private readonly productVariantService: ProductVariantService,
    private readonly optionGroupService: ProductOptionGroupService,
    private readonly optionService: ProductOptionService,
    private readonly taxCategoryService: TaxCategoryService,
    private readonly variantLookupService: VariantLookupService,
    private readonly internalGtinService: InternalGtinService,
  ) {}

  /** Muss in einer Transaktion laufen (Resolver: `@Transaction()`), damit nichts Halbes zurückbleibt. */
  async capture(
    ctx: RequestContext,
    input: CaptureProductInput,
  ): Promise<Translated<ProductVariant>> {
    // Nur im Standardkanal: In einem anderen Kanal entstünde der Artikel dort statt als Entwurf
    const standard = await this.channelService.getDefaultChannel(ctx);
    if (!idsAreEqual(ctx.channelId, standard.id)) {
      throw new UserInputError('Die Kurzerfassung ist nur im Standardkanal möglich');
    }
    const data = normalizeCaptureInput(input);
    if (data.gtin && (await this.variantLookupService.isGtinTaken(ctx, data.gtin))) {
      throw new UserInputError('Dieser Strichcode ist bereits einem Artikel zugeordnet');
    }
    const taxCategoryId = await this.resolveTaxCategory(ctx, data.taxCategoryId);
    const target = data.productId
      ? await this.existingProduct(ctx, data.productId, data)
      : await this.newProduct(ctx, data);

    // Vendure weist eine neue Variante automatisch allen Kanälen ihres Artikels zu. Bei einem
    // bereits freigegebenen Artikel wäre sie damit sofort im Onlineshop, und die Erfassung
    // scheiterte an fehlenden Rechten im Shop-Kanal. Der Artikel wird deshalb für die Dauer des
    // Anlegens aus den übrigen Kanälen gelöst; ausserhalb der Transaktion ist das nie sichtbar.
    const otherChannelIds = await this.otherChannelsOf(ctx, target.productId);
    if (otherChannelIds.length > 0) {
      await this.channelService.removeFromChannels(ctx, Product, target.productId, otherChannelIds);
    }
    // Artikel ohne Hersteller-Code erhalten einen eigenen. Erst hier, nach allen Prüfungen, damit
    // eine abgewiesene Erfassung keine Laufnummer verbraucht.
    const gtin = data.gtin ?? (await this.internalGtinService.next(ctx));
    const [created] = await this.productVariantService.create(ctx, [
      {
        productId: target.productId,
        sku: gtin,
        price: data.price,
        taxCategoryId,
        optionIds: target.optionIds,
        translations: [
          {
            languageCode: lang,
            name: [target.productName, ...target.optionLabels].join(' '),
          },
        ],
        customFields: { gtin },
      },
    ]);
    if (otherChannelIds.length > 0) {
      await this.channelService.assignToChannels(ctx, Product, target.productId, otherChannelIds);
    }
    const variant = created && (await this.productVariantService.findOne(ctx, created.id));
    if (!variant) throw new Error('Kurzerfassung: angelegte Variante nicht gefunden');
    return variant;
  }

  /** Kanäle des Artikels ausser dem aktuellen (Standardkanal), z. B. der Shop-Kanal. */
  private async otherChannelsOf(ctx: RequestContext, productId: ID): Promise<ID[]> {
    const product = await this.connection.getRepository(ctx, Product).findOne({
      where: { id: productId },
      relations: { channels: true },
      loadEagerRelations: false,
    });
    return (product?.channels ?? [])
      .map((c) => c.id)
      .filter((id) => !idsAreEqual(id, ctx.channelId));
  }

  private async newProduct(ctx: RequestContext, data: CaptureData) {
    const category = await this.connection
      .getRepository(ctx, FacetValue)
      .findOne({ where: { id: data.categoryId }, relations: ['facet'] });
    if (category?.facet.code !== CATEGORY_FACET_CODE) {
      throw new UserInputError('Unbekannte Kategorie');
    }
    const name = data.name ?? '';
    const product = await this.productService.create(ctx, {
      facetValueIds: [...new Set([category.id, ...data.facetValueIds])],
      translations: [{ languageCode: lang, name, slug: name, description: '' }],
    });

    const optionIds: ID[] = [];
    const optionLabels: string[] = [];
    for (const { kind, label } of OPTION_KINDS) {
      const value = valueOf(data, kind);
      if (!value) continue;
      const group = await this.optionGroupService.create(ctx, {
        code: kind,
        translations: [{ languageCode: lang, name: label }],
      });
      await this.productService.addOptionGroupToProduct(ctx, product.id, group.id);
      optionIds.push(await this.createOption(ctx, group.id, value));
      optionLabels.push(value);
    }
    return { productId: product.id, productName: name, optionIds, optionLabels };
  }

  /**
   * Weitere Variante: braucht zu jeder Optionsgruppe des Artikels genau einen Wert. Ein Artikel
   * ohne Grösse/Farbe kann hier keine zweite Variante bekommen; das Umstellen eines Artikels auf
   * Varianten ist Stammdatenpflege (Dashboard).
   */
  private async existingProduct(ctx: RequestContext, productId: ID, data: CaptureData) {
    const product = await this.productService.findOne(ctx, productId, ['optionGroups']);
    if (!product) throw new UserInputError('Artikel nicht gefunden');
    const groups = product.optionGroups.filter((group) => !group.deletedAt);
    if (groups.length === 0) {
      throw new UserInputError(
        'Dieser Artikel hat keine Grösse oder Farbe; eine weitere Variante ist hier nicht möglich',
      );
    }

    const optionIds: ID[] = [];
    const optionLabels: string[] = [];
    const used = new Set<OptionKind>();
    for (const group of groups) {
      const kind = kindOf(group);
      if (!kind || used.has(kind)) {
        throw new UserInputError(
          'Dieser Artikel hat Optionen, die die Kurzerfassung nicht kennt; bitte im Dashboard erfassen',
        );
      }
      used.add(kind);
      const value = valueOf(data, kind);
      if (!value) {
        const label = OPTION_KINDS.find((o) => o.kind === kind)?.label ?? kind;
        throw new UserInputError(`${label} fehlt`);
      }
      // Bestehende Option an der Bezeichnung erkennen, nicht am Code: «62/68» und «62-68» haben
      // denselben Code, sind aber verschiedene Grössen. Schreibweise der bestehenden übernehmen.
      const { items: options } = await this.optionService.findAll(ctx, { take: 1000 }, group.id);
      const option = options.find((o) => optionKey(o.name) === optionKey(value));
      optionIds.push(option ? option.id : await this.createOption(ctx, group.id, value));
      optionLabels.push(option?.name || value);
    }
    for (const { kind, label } of OPTION_KINDS) {
      if (valueOf(data, kind) && !used.has(kind)) {
        throw new UserInputError(`Dieser Artikel hat keine ${label}`);
      }
    }
    return { productId: product.id, productName: product.name, optionIds, optionLabels };
  }

  private async createOption(ctx: RequestContext, groupId: ID, value: string): Promise<ID> {
    const option = await this.optionService.create(ctx, groupId, {
      code: optionCode(value),
      translations: [{ languageCode: lang, name: value }],
    });
    return option.id;
  }

  /** Gewählte Steuerkategorie, sonst die als Standard markierte, sonst «Normalsatz». */
  private async resolveTaxCategory(ctx: RequestContext, wanted?: ID): Promise<ID> {
    if (wanted) {
      const category = await this.taxCategoryService.findOne(ctx, wanted);
      if (!category) throw new UserInputError('Unbekannte MWST-Kategorie');
      return category.id;
    }
    const { items } = await this.taxCategoryService.findAll(ctx);
    const category =
      items.find((c) => c.isDefault) ?? items.find((c) => c.name === FALLBACK_TAX_CATEGORY);
    if (!category) throw new UserInputError('MWST-Kategorie fehlt');
    return category.id;
  }
}
