import { LanguageCode, Permission, type InitialData } from '@vendure/core';
import {
  adjustStock,
  captureProduct,
  countStock,
  managePurchasing,
  manageStocktake,
  publishProduct,
  readPurchasePrice,
  receiveStock,
  transferStock,
} from '../plugins/zero7-inventory/permissions';
import { managePos, sellAtPos } from '../plugins/zero7-core/pos-permissions';

/** Custom permissions are valid values of the Permission enum at runtime. */
const custom = (definition: { Permission: string }) => definition.Permission as Permission;

/**
 * Base data for zero-7: zone Switzerland, Swiss VAT, click & collect, staff roles.
 * Roles follow the specification "roles and permissions" (least privilege).
 */

const verkauf: Permission[] = [
  Permission.ReadCatalog,
  Permission.ReadProduct,
  Permission.ReadStockLocation,
  Permission.ReadOrder,
  Permission.CreateOrder,
  Permission.UpdateOrder,
  Permission.ReadCustomer,
  Permission.CreateCustomer,
  Permission.UpdateCustomer,
  Permission.ReadPromotion,
  // Products & stock (specification phase 2, section 7)
  custom(captureProduct),
  custom(transferStock),
  // Point of sale (pos service)
  custom(sellAtPos),
];

// Deliberately without general create/update of products: capture runs through the quick capture
// (CaptureProduct); shop release and master data belong to the store manager.
const lager: Permission[] = [
  Permission.ReadCatalog,
  Permission.ReadProduct,
  Permission.ReadAsset,
  Permission.CreateAsset,
  Permission.UpdateAsset,
  Permission.ReadStockLocation,
  Permission.ReadOrder,
  Permission.UpdateOrder,
  // Products & stock (specification phase 2, section 7)
  custom(captureProduct),
  custom(transferStock),
  custom(receiveStock),
  custom(countStock),
];

const filialleitung: Permission[] = [
  ...new Set([
    ...verkauf,
    ...lager,
    Permission.CreateCatalog,
    Permission.UpdateCatalog,
    Permission.CreateProduct,
    Permission.UpdateProduct,
    Permission.CreatePromotion,
    Permission.UpdatePromotion,
    Permission.DeletePromotion,
    Permission.ReadCollection,
    Permission.CreateCollection,
    Permission.UpdateCollection,
    Permission.ReadFacet,
    Permission.CreateFacet,
    Permission.UpdateFacet,
    Permission.ReadShippingMethod,
    Permission.ReadPaymentMethod,
    // Products & stock (specification phase 2, section 7)
    custom(adjustStock),
    custom(manageStocktake),
    custom(readPurchasePrice),
    custom(publishProduct),
    custom(managePurchasing),
    custom(managePos),
  ]),
];

export const initialData: InitialData = {
  defaultLanguage: LanguageCode.de,
  defaultZone: 'Schweiz',
  roles: [
    { code: 'verkauf', description: 'Verkauf / Kasse', permissions: verkauf },
    { code: 'lager', description: 'Lager / Wareneingang', permissions: lager },
    { code: 'filialleitung', description: 'Filialleitung', permissions: filialleitung },
  ],
  countries: [
    { name: 'Schweiz', code: 'CH', zone: 'Schweiz' },
    { name: 'Liechtenstein', code: 'LI', zone: 'Schweiz' },
  ],
  // Prices include VAT (pricesIncludeTax = true on the channel)
  taxRates: [
    { name: 'Normalsatz', percentage: 8.1 },
    { name: 'Reduzierter Satz', percentage: 2.6 },
    { name: 'Steuerfrei', percentage: 0 },
  ],
  shippingMethods: [{ name: 'Click & Collect – Abholung im Laden', price: 0 }],
  // Payment methods come from the environment (scripts/checkout.ts).
  paymentMethods: [],
  collections: [],
};
