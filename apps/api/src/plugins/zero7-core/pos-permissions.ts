import { PermissionDefinition } from '@vendure/core';

/**
 * Permissions of the pos service (ADR-0008). Defined here because staff identities and
 * roles live in the commerce core; the pos service checks them server-side.
 */
export const sellAtPos = new PermissionDefinition({
  name: 'SellAtPos',
  description: 'Kassieren: Kassensitzung öffnen und schliessen, Belege erstellen',
});

export const managePos = new PermissionDefinition({
  name: 'ManagePos',
  description: 'Kassenplätze verwalten, Tagesabschlüsse und Kassenjournal einsehen',
});

export const posPermissions = [sellAtPos, managePos];
