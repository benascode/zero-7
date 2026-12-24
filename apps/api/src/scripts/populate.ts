/**
 * Fills an empty database with the zero-7 base data.
 * Run: pnpm db:populate (after `pnpm infra:up`).
 * Idempotent: base data only on an empty database; catalogue structure and role permissions are
 * completed on every run (see catalog-structure.ts).
 */
import {
  bootstrap,
  ChannelService,
  CountryService,
  CurrencyCode,
  LanguageCode,
  RequestContextService,
  StockLocationService,
} from '@vendure/core';
import { populate } from '@vendure/core/cli';
import { config } from '../vendure-config';
import { ensureCatalogStructure } from './catalog-structure';
import { ensureCheckout } from './checkout';
import { initialData } from './initial-data';
import { migrateOrThrow } from '../run-migrations';

async function main() {
  const populateConfig = {
    ...config,
    apiOptions: { ...config.apiOptions, port: 3099 },
    // No dashboard or mail needed while populating
    plugins: (config.plugins ?? []).filter((p) => {
      const name =
        (p as { name?: string; module?: { name?: string } }).module?.name ??
        (p as { name?: string }).name;
      return name !== 'DashboardPlugin' && name !== 'Zero7AccountMailPlugin';
    }),
  };

  await migrateOrThrow(populateConfig);

  const probe = await bootstrap(populateConfig);
  const probeCtx = await probe.get(RequestContextService).create({ apiType: 'admin' });
  const existing = await probe.get(CountryService).findAll(probeCtx, { take: 1 });
  if (existing.totalItems > 0) {
    await ensureCatalogStructure(probe, probeCtx);
    await ensureCheckout(probe, probeCtx);
    await probe.close();
    console.warn('Base data present; catalogue structure, role permissions and checkout checked.');
    return;
  }
  await probe.close();

  const app = await populate(() => bootstrap(populateConfig), initialData);
  const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });

  // Default channel: CHF, prices including VAT, four languages
  const channelService = app.get(ChannelService);
  const channel = await channelService.getDefaultChannel(ctx);
  await channelService.update(ctx, {
    id: channel.id,
    defaultCurrencyCode: CurrencyCode.CHF,
    availableCurrencyCodes: [CurrencyCode.CHF],
    pricesIncludeTax: true,
    availableLanguageCodes: [LanguageCode.de, LanguageCode.en, LanguageCode.fr, LanguageCode.it],
  });

  // Stock locations: Laden (sales floor) and Lager (stock room)
  const stockLocationService = app.get(StockLocationService);
  const defaultLocation = await stockLocationService.defaultStockLocation(ctx);
  await stockLocationService.update(ctx, {
    id: defaultLocation.id,
    name: 'Laden',
    description: 'Verkaufsfläche Uraniastrasse 35, Zürich',
  });
  await stockLocationService.create(ctx, { name: 'Lager', description: 'Lager / Reserve' });

  await ensureCatalogStructure(app, ctx);
  await ensureCheckout(app, ctx);

  await app.close();
  console.warn(
    'Base data created: CHF, Swiss VAT, click & collect, roles, stock locations, catalogue.',
  );
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
