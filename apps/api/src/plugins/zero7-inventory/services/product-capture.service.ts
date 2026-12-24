import { Injectable } from '@nestjs/common';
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
import { InternalGtinService } from './internal-gtin.service';
import { VariantLookupService } from './variant-lookup.service';

const lang = LanguageCode.de;

/** Facet whose values form the categories (collections). */
const CATEGORY_FACET_CODE = 'category';
/** Tax category when none is chosen and none is marked as default. */
const FALLBACK_TAX_CATEGORY = 'Normalsatz';

/** The two option groups of the quick capture. */
const OPTION_KINDS = [
  { kind: 'size', label: 'Grösse' },
  { kind: 'color', label: 'Farbe' },
] as const;
type OptionKind = (typeof OPTION_KINDS)[number]['kind'];

const valueOf = (data: CaptureData, kind: OptionKind) => (kind === 'size' ? data.size : data.color);

/** Recognises the group by its code: «size» (quick capture) or «<product>-size» (dashboard). */
function kindOf(group: ProductOptionGroup): OptionKind | undefined {
  return OPTION_KINDS.find(({ kind }) => group.code === kind || group.code.endsWith(`-${kind}`))
    ?.kind;
}

/**
 * Quick capture (specification phase 2, section 5.1): creates a product with one variant or adds
 * another variant to an existing product.
 *
 * The product is created in the default channel only and is therefore a draft (ADR-0007): it can
 * be sold at the till, but shows up in the online shop only after release.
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

  /** Must run in a transaction (resolver: `@Transaction()`) so nothing half-done remains. */
  async capture(
    ctx: RequestContext,
    input: CaptureProductInput,
  ): Promise<Translated<ProductVariant>> {
    // Default channel only: in another channel the product would be created there, not as a draft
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

    // Vendure assigns a new variant to all channels of its product. For a released product it
    // would be in the online shop at once, and the capture would fail for lack of permissions in
    // the shop channel. The product is therefore detached from the other channels while the
    // variant is created; outside the transaction this is never visible.
    const otherChannelIds = await this.otherChannelsOf(ctx, target.productId);
    if (otherChannelIds.length > 0) {
      await this.channelService.removeFromChannels(ctx, Product, target.productId, otherChannelIds);
    }
    // Products without a manufacturer code get an own one. Only here, after all checks, so a
    // rejected capture does not use up a sequence number.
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
    if (!variant) throw new Error('quick capture: created variant not found');
    return variant;
  }

  /** Channels of the product other than the current (default) one, e.g. the shop channel. */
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
   * Another variant: needs exactly one value per option group of the product. A product without
   * size/colour cannot get a second variant here; switching a product to variants is master data
   * maintenance (dashboard).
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
      // Match an existing option by its name, not its code: «62/68» and «62-68» share a code but
      // are different sizes. Keep the spelling of the existing one.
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

  /** The chosen tax category, else the one marked as default, else «Normalsatz». */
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
