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

/** Eigene Berechtigungen sind zur Laufzeit gültige Werte des Permission-Enums. */
const custom = (definition: { Permission: string }) => definition.Permission as Permission;

/**
 * Grunddaten für zero-7: Zone Schweiz, Schweizer MWST, Click & Collect, Mitarbeiterrollen.
 * Rollen nach Spezifikation „Rollen und Berechtigungen“ (Least Privilege).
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
  // Artikel & Lager (Spezifikation Phase 2, Abschnitt 7)
  custom(captureProduct),
  custom(transferStock),
];

// Bewusst ohne allgemeines Anlegen/Ändern von Artikeln: Erfassung läuft über die Kurzerfassung
// (CaptureProduct); Freigabe für den Shop und Stammdatenpflege sind der Filialleitung vorbehalten.
const lager: Permission[] = [
  Permission.ReadCatalog,
  Permission.ReadProduct,
  Permission.ReadAsset,
  Permission.CreateAsset,
  Permission.UpdateAsset,
  Permission.ReadStockLocation,
  Permission.ReadOrder,
  Permission.UpdateOrder,
  // Artikel & Lager (Spezifikation Phase 2, Abschnitt 7)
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
    // Artikel & Lager (Spezifikation Phase 2, Abschnitt 7)
    custom(adjustStock),
    custom(manageStocktake),
    custom(readPurchasePrice),
    custom(publishProduct),
    custom(managePurchasing),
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
  // Preise verstehen sich inkl. MWST (pricesIncludeTax = true auf dem Kanal)
  taxRates: [
    { name: 'Normalsatz', percentage: 8.1 },
    { name: 'Reduzierter Satz', percentage: 2.6 },
    { name: 'Steuerfrei', percentage: 0 },
  ],
  shippingMethods: [{ name: 'Click & Collect – Abholung im Laden', price: 0 }],
  paymentMethods: [
    {
      name: 'Testzahlung (nur Entwicklung)',
      handler: {
        code: 'dummy-payment-handler',
        arguments: [{ name: 'automaticSettle', value: 'false' }],
      },
    },
  ],
  collections: [],
};
