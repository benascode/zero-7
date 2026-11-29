/**
 * Sortimentsstruktur, Shop-Kanal und Rollenrechte für Artikel & Lager (Spezifikation Phase 2).
 * Idempotent: Facetten, Kategorien und der Kanal werden nur ergänzt; die Rechte der drei
 * Mitarbeiterrollen werden mit der Definition im Code abgeglichen. Wird von `pnpm db:populate` bei jedem Aufruf
 * ausgeführt, auch auf einer bereits befüllten Datenbank.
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

/** Die laufende Vendure-Anwendung, wie sie `bootstrap()` liefert. */
type App = Awaited<ReturnType<typeof bootstrap>>;

const lang = LanguageCode.de;

/** Merkmale als Facetten. Marke und Saison starten leer und wachsen bei der Erfassung. */
const FACETS: Array<{ code: string; name: string; values: Array<{ code: string; name: string }> }> =
  [
    {
      code: 'category',
      name: 'Kategorie',
      // Codes entsprechen den Pfaden im Shop (/sortiment/<code>)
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
      // Codes entsprechen dem Filter «nach Alter» im Shop (?alter=<code>)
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

/** Pro Kategorie eine Collection, die alle Artikel mit dem passenden Merkmal enthält. */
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
 * Gleicht die drei Mitarbeiterrollen mit der Definition in initial-data.ts ab (hinzufügen und
 * entziehen). Die Definition im Code ist massgebend; Änderungen an diesen Rollen im Dashboard
 * werden beim nächsten `pnpm db:populate` überschrieben.
 * Direkt über das Repository: RoleService zeigt Rollen nur einem angemeldeten Benutzer.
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
 * Kanal des Onlineshops (ADR-0007): gleiche Währung, Sprachen und Zonen wie der Standardkanal.
 * Kategorien, Merkmale und Lagerorte werden ihm zugewiesen; Artikel erst bei der Freigabe.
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
      throw new Error('Standardkanal ohne Steuer- oder Versandzone; Grunddaten unvollständig.');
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
      throw new Error(`Shop-Kanal konnte nicht angelegt werden: ${created.message}`);
    }
    shop = created;
  }

  // Direkt über den ChannelService: die assign…ToChannel-Methoden der Fachservices verlangen
  // einen angemeldeten Benutzer. Bereits zugewiesene Einträge bleiben unverändert.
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
  // Vendure zählt in einem Kanal nur den Bestand der ihm zugewiesenen Lagerorte
  const stockLocations = await connection.getRepository(ctx, StockLocation).find();
  for (const location of stockLocations) {
    await channelService.assignToChannels(ctx, StockLocation, location.id, [shop.id]);
  }
}
