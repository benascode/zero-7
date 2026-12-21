/**
 * Catalogue structure, shop channel and role permissions for products & stock (specification
 * phase 2). Idempotent: facets, categories and the channel are only added; the permissions of the
 * three staff roles are synced with the definition in code. Runs on every `pnpm db:populate`,
 * also on a populated database.
 */
import {
  type bootstrap,
  Channel,
  ChannelService,
  Collection,
  CollectionService,
  CurrencyCode,
  Facet,
  FacetService,
  FacetValue,
  FacetValueService,
  LanguageCode,
  Permission,
  Role,
  StockLocation,
  TransactionalConnection,
  type ID,
  type RequestContext,
} from '@vendure/core';
import { SHOP_CHANNEL_CODE } from '../plugins/zero7-core/channels';
import { initialData } from './initial-data';

/** The running Vendure application as returned by `bootstrap()`. */
type App = Awaited<ReturnType<typeof bootstrap>>;

const lang = LanguageCode.de;

/** Attributes as facets. Brand and season start empty and grow with each capture. */
const FACETS: Array<{ code: string; name: string; values: Array<{ code: string; name: string }> }> =
  [
    {
      code: 'category',
      name: 'Kategorie',
      // Codes match the shop paths (/sortiment/<code>)
      values: [
        { code: 'baby', name: 'Baby' },
        { code: 'kids', name: 'Kinder' },
        { code: 'shoes', name: 'Schuhe' },
        { code: 'toys', name: 'Spielwaren' },
        { code: 'strollers', name: 'Kinderwagen & Autositze' },
      ],
    },
    {
      code: 'age-group',
      name: 'Altersgruppe',
      // Codes match the shop's age filter (?alter=<code>)
      values: [
        { code: 'a0', name: '0–12 Monate' },
        { code: 'a1', name: '1–3 Jahre' },
        { code: 'a4', name: '4–7 Jahre' },
        { code: 'a8', name: '8–12 Jahre' },
        { code: 'a12', name: 'Ab 12 Jahren' },
      ],
    },
    {
      code: 'gender',
      name: 'Geschlecht',
      values: [
        { code: 'girls', name: 'Mädchen' },
        { code: 'boys', name: 'Jungen' },
        { code: 'unisex', name: 'Unisex' },
      ],
    },
    { code: 'brand', name: 'Marke', values: [] },
    { code: 'season', name: 'Saison', values: [] },
  ];

async function ensureFacets(app: App, ctx: RequestContext) {
  const facetService = app.get(FacetService);
  const facetValueService = app.get(FacetValueService);
  const valueIds = new Map<string, ID>();

  for (const def of FACETS) {
    const facet =
      (await facetService.findByCode(ctx, def.code, lang)) ??
      (await facetService.create(ctx, {
        code: def.code,
        isPrivate: false,
        translations: [{ languageCode: lang, name: def.name }],
      }));
    const existing = await facetValueService.findByFacetId(ctx, facet.id);
    for (const value of def.values) {
      const found =
        existing.find((v) => v.code === value.code) ??
        (await facetValueService.create(ctx, facet, {
          code: value.code,
          translations: [{ languageCode: lang, name: value.name }],
        }));
      valueIds.set(`${def.code}:${value.code}`, found.id);
    }
  }
  return valueIds;
}

/** One collection per category holding all products with the matching attribute. */
async function ensureCollections(app: App, ctx: RequestContext, valueIds: Map<string, ID>) {
  const collectionService = app.get(CollectionService);
  const categories = FACETS.find((f) => f.code === 'category')?.values ?? [];

  for (const category of categories) {
    if (await collectionService.findOneBySlug(ctx, category.code)) continue;
    const facetValueId = valueIds.get(`category:${category.code}`);
    await collectionService.create(ctx, {
      isPrivate: false,
      translations: [
        { languageCode: lang, name: category.name, slug: category.code, description: '' },
      ],
      filters: [
        {
          code: 'facet-value-filter',
          arguments: [
            { name: 'facetValueIds', value: JSON.stringify([String(facetValueId)]) },
            { name: 'containsAny', value: 'false' },
            { name: 'combineWithAnd', value: 'true' },
          ],
        },
      ],
    });
  }
}

/**
 * Syncs the three staff roles with the definition in initial-data.ts (grant and revoke). The
 * definition in code wins; changes to these roles in the dashboard are overwritten by the next
 * `pnpm db:populate`. Uses the repository directly: RoleService shows roles only to a signed-in
 * user.
 */
async function ensureRolePermissions(app: App, ctx: RequestContext) {
  const roles = app.get(TransactionalConnection).getRepository(ctx, Role);
  for (const def of initialData.roles ?? []) {
    const role = await roles.findOne({ where: { code: def.code } });
    if (!role) continue;
    const wanted = [...new Set([Permission.Authenticated, ...def.permissions])];
    const same =
      wanted.length === role.permissions.length &&
      wanted.every((p) => role.permissions.includes(p));
    if (same) continue;
    role.permissions = wanted;
    await roles.save(role, { reload: false });
  }
}

export async function ensureCatalogStructure(app: App, ctx: RequestContext) {
  const valueIds = await ensureFacets(app, ctx);
  await ensureCollections(app, ctx, valueIds);
  await ensureShopChannel(app, ctx);
  await ensureRolePermissions(app, ctx);
}

/**
 * Channel of the online shop (ADR-0007): same currency, languages and zones as the default
 * channel. Categories, attributes and stock locations are assigned to it; products only on release.
 */
async function ensureShopChannel(app: App, ctx: RequestContext) {
  const channelService = app.get(ChannelService);
  const connection = app.get(TransactionalConnection);
  const channels = connection.getRepository(ctx, Channel);

  let shop = await channels.findOne({ where: { code: SHOP_CHANNEL_CODE } });
  if (!shop) {
    const standard = await channels.findOneOrFail({
      where: { id: (await channelService.getDefaultChannel(ctx)).id },
      relations: ['defaultTaxZone', 'defaultShippingZone'],
    });
    if (!standard.defaultTaxZone || !standard.defaultShippingZone) {
      throw new Error('default channel has no tax or shipping zone; base data incomplete');
    }
    const created = await channelService.create(ctx, {
      code: SHOP_CHANNEL_CODE,
      token: SHOP_CHANNEL_CODE,
      defaultLanguageCode: standard.defaultLanguageCode,
      availableLanguageCodes: standard.availableLanguageCodes,
      defaultCurrencyCode: CurrencyCode.CHF,
      availableCurrencyCodes: [CurrencyCode.CHF],
      pricesIncludeTax: true,
      defaultTaxZoneId: standard.defaultTaxZone.id,
      defaultShippingZoneId: standard.defaultShippingZone.id,
    });
    if (!(created instanceof Channel)) {
      throw new Error(`could not create the shop channel: ${created.message}`);
    }
    shop = created;
  }

  // Directly through ChannelService: the assign…ToChannel methods of the domain services need a
  // signed-in user. Entries already assigned stay unchanged.
  const facets = await connection.getRepository(ctx, Facet).find({ relations: ['values'] });
  for (const facet of facets) {
    await channelService.assignToChannels(ctx, Facet, facet.id, [shop.id]);
    for (const value of facet.values) {
      await channelService.assignToChannels(ctx, FacetValue, value.id, [shop.id]);
    }
  }
  const collections = await connection.getRepository(ctx, Collection).find();
  for (const collection of collections) {
    await channelService.assignToChannels(ctx, Collection, collection.id, [shop.id]);
  }
  // In a channel Vendure counts only the stock of the locations assigned to it
  const stockLocations = await connection.getRepository(ctx, StockLocation).find();
  for (const location of stockLocations) {
    await channelService.assignToChannels(ctx, StockLocation, location.id, [shop.id]);
  }
}
