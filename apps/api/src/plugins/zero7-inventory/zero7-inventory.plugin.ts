import { PluginCommonModule, VendurePlugin } from '@vendure/core';
import { adminApiExtensions } from './api/api-extensions';
import { ProductCaptureResolver } from './api/product-capture.resolver';
import { VariantLookupResolver } from './api/variant-lookup.resolver';
import { variantCustomFields } from './custom-fields';
import { inventoryPermissions } from './permissions';
import { InternalGtinService } from './services/internal-gtin.service';
import { ProductCaptureService } from './services/product-capture.service';
import { VariantLookupService } from './services/variant-lookup.service';

/**
 * Products & stock in the commerce core: permissions, variant custom fields, barcode lookup and
 * quick capture. Stock movements (receipts, transfers, stocktakes) live in the inventory service
 * (ADR-0008); see docs/spec/phase-2-products-stock.md.
 */
@VendurePlugin({
  imports: [PluginCommonModule],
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
