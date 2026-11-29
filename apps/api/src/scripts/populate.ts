/**
 * Befüllt eine leere Datenbank mit den zero-7-Grunddaten.
 * Aufruf: pnpm db:populate (nach `pnpm infra:up`).
 * Idempotent: Grunddaten nur auf leerer Datenbank; Sortimentsstruktur und Rollenrechte
 * werden bei jedem Aufruf ergänzt (siehe catalog-structure.ts).
 */
import {
  bootstrap,
  ChannelService,
  CountryService,
  CurrencyCode,
  LanguageCode,
  RequestContextService,
  runMigrations,
  StockLocationService,
} from '@vendure/core';
import { populate } from '@vendure/core/cli';
import { config } from '../vendure-config';
import { ensureCatalogStructure } from './catalog-structure';
import { initialData } from './initial-data';

async function main() {
  const populateConfig = {
    ...config,
    apiOptions: { ...config.apiOptions, port: 3099 },
    // Kein Dashboard/Mail beim Befüllen nötig
    plugins: (config.plugins ?? []).filter((p) => {
      const name =
        (p as { name?: string; module?: { name?: string } }).module?.name ??
        (p as { name?: string }).name;
      return name !== 'DashboardPlugin' && name !== 'EmailPlugin';
    }),
  };

  await runMigrations(populateConfig);

  const probe = await bootstrap(populateConfig);
  const probeCtx = await probe.get(RequestContextService).create({ apiType: 'admin' });
  const existing = await probe.get(CountryService).findAll(probeCtx, { take: 1 });
  if (existing.totalItems > 0) {
    await ensureCatalogStructure(probe, probeCtx);
    await probe.close();
    console.warn('Grunddaten vorhanden; Sortimentsstruktur und Rollenrechte geprüft.');
    return;
  }
  await probe.close();

  const app = await populate(() => bootstrap(populateConfig), initialData);
  const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });

  // Standardkanal: CHF, Preise inkl. MWST, vier Sprachen
  const channelService = app.get(ChannelService);
  const channel = await channelService.getDefaultChannel(ctx);
  await channelService.update(ctx, {
    id: channel.id,
    defaultCurrencyCode: CurrencyCode.CHF,
    availableCurrencyCodes: [CurrencyCode.CHF],
    pricesIncludeTax: true,
    availableLanguageCodes: [LanguageCode.de, LanguageCode.en, LanguageCode.fr, LanguageCode.it],
  });

  // Lagerorte: Laden (Verkaufsfläche) und Lager
  const stockLocationService = app.get(StockLocationService);
  const defaultLocation = await stockLocationService.defaultStockLocation(ctx);
  await stockLocationService.update(ctx, {
    id: defaultLocation.id,
    name: 'Laden',
    description: 'Verkaufsfläche Uraniastrasse 35, Zürich',
  });
  await stockLocationService.create(ctx, { name: 'Lager', description: 'Lager / Reserve' });

  await ensureCatalogStructure(app, ctx);

  await app.close();
  console.warn('Grunddaten angelegt: CHF, MWST CH, Click & Collect, Rollen, Lagerorte, Sortiment.');
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
