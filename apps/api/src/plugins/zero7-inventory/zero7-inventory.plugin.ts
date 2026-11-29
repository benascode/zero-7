import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { adminApiExtensions } from './api/api-extensions';
import { ProductCaptureResolver } from './api/product-capture.resolver';
import { VariantLookupResolver } from './api/variant-lookup.resolver';
import { variantCustomFields } from './custom-fields';
import { InventoryEntry } from './entities/inventory-entry.entity';
import { inventoryPermissions } from './permissions';
import { InternalGtinService } from './services/internal-gtin.service';
import { ProductCaptureService } from './services/product-capture.service';
import { VariantLookupService } from './services/variant-lookup.service';

/**
 * Artikel & Lager (Phase 2): Berechtigungen, Zusatzfelder der Variante, Lagerjournal, Suche per
 * Strichcode und Kurzerfassung. Weitere Abläufe (Wareneingang, Umlagerung, Inventur) folgen schrittweise,
 * siehe docs/spec/phase-2-artikel-lager.md.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
  entities: [InventoryEntry],
  providers: [VariantLookupService, InternalGtinService, ProductCaptureService],
  adminApiExtensions: {
    schema: adminApiExtensions,
    resolvers: [VariantLookupResolver, ProductCaptureResolver],
  },
  compatibility: '^3.0.0',
  configuration: (config) => {
    config.authOptions.customPermissions = [
      ...(config.authOptions.customPermissions ?? []),
      ...inventoryPermissions,
    ];
    config.customFields.ProductVariant = [
      ...(config.customFields.ProductVariant ?? []),
      ...variantCustomFields,
    ];
    return config;
  },
})
export class Zero7InventoryPlugin {}
