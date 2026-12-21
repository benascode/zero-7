import { LanguageCode, type CustomFieldConfig } from '@vendure/core';
import { isValidGtin } from '@zero7/shared';
import { readPurchasePrice } from './permissions';

const de = (value: string) => [{ languageCode: LanguageCode.de, value }];

/**
 * Additional fields of the variant (specification phase 2, section 4).
 * Amounts in Rappen excluding VAT (ADR-0004).
 */
export const variantCustomFields: CustomFieldConfig[] = [
  {
    name: 'gtin',
    type: 'string',
    length: 14,
    nullable: true,
    unique: true,
    label: de('Strichcode (GTIN)'),
    description: de('Hersteller-Code oder eigener EAN-13; eindeutig pro Variante'),
    validate: (value) => {
      // Only «no code» (null) is allowed; an empty string would block the unique constraint
      if (value !== null && value !== undefined && !isValidGtin(value)) {
        return de('Ungültiger Strichcode: Länge oder Prüfziffer stimmt nicht');
      }
    },
  },
  {
    name: 'purchasePriceAverage',
    type: 'int',
    nullable: true,
    min: 0,
    public: false,
    readonly: true,
    requiresPermission: readPurchasePrice.Permission,
    label: de('Einkaufspreis (gleitender Durchschnitt)'),
    description: de('In Rappen exkl. MWST; wird beim Wareneingang berechnet'),
  },
  {
    name: 'purchasePriceLast',
    type: 'int',
    nullable: true,
    min: 0,
    public: false,
    readonly: true,
    requiresPermission: readPurchasePrice.Permission,
    label: de('Letzter Einkaufspreis'),
    description: de('In Rappen exkl. MWST; wird beim Wareneingang gesetzt'),
  },
  {
    name: 'minStock',
    type: 'int',
    nullable: true,
    min: 0,
    public: false,
    // Readable for all staff; only those allowed to edit products can change it (store manager)
    label: de('Mindestbestand'),
    description: de('Gesamt über alle Lagerorte; leer = keine Überwachung'),
  },
];
