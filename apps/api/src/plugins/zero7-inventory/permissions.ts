import { PermissionDefinition } from '@vendure/core';

/**
 * Berechtigungen für Artikel & Lager (Spezifikation Phase 2, Abschnitt 7).
 * Sie werden serverseitig mit `@Allow(...)` geprüft und in den Grunddaten den Rollen zugewiesen.
 */
export const captureProduct = new PermissionDefinition({
  name: 'CaptureProduct',
  description: 'Artikel per Scan als Entwurf erfassen (Kurzerfassung)',
});

export const transferStock = new PermissionDefinition({
  name: 'TransferStock',
  description: 'Bestand zwischen Lagerorten umlagern',
});

export const receiveStock = new PermissionDefinition({
  name: 'ReceiveStock',
  description: 'Wareneingang buchen',
});

export const countStock = new PermissionDefinition({
  name: 'CountStock',
  description: 'In einer Inventur zählen',
});

export const adjustStock = new PermissionDefinition({
  name: 'AdjustStock',
  description: 'Bestand mit Grund korrigieren',
});

export const manageStocktake = new PermissionDefinition({
  name: 'ManageStocktake',
  description: 'Inventur eröffnen und abschliessen',
});

export const readPurchasePrice = new PermissionDefinition({
  name: 'ReadPurchasePrice',
  description: 'Einkaufspreise und Lagerwert sehen',
});

export const publishProduct = new PermissionDefinition({
  name: 'PublishProduct',
  description: 'Artikel für den Onlineshop freigeben',
});

export const managePurchasing = new PermissionDefinition({
  name: 'ManagePurchasing',
  description: 'Lieferanten und Mindestbestände pflegen',
});

export const inventoryPermissions = [
  captureProduct,
  transferStock,
  receiveStock,
  countStock,
  adjustStock,
  manageStocktake,
  readPurchasePrice,
  publishProduct,
  managePurchasing,
];
