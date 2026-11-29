import { LanguageCode, type CustomFieldConfig } from '@vendure/core';
import { isValidGtin } from '@zero7/shared';
import { readPurchasePrice } from './permissions';

const de = (value: string) => [{ languageCode: LanguageCode.de, value }];

/**
 * Zusätzliche Felder der Variante (Spezifikation Phase 2, Abschnitt 4).
 * Beträge in Rappen exkl. MWST (ADR-0004).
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
      // Nur «kein Code» (null) ist erlaubt; ein leerer Text würde die Eindeutigkeit blockieren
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
    // Für alle Mitarbeitenden lesbar; ändern kann nur, wer Artikel bearbeiten darf (Filialleitung)
    label: de('Mindestbestand'),
    description: de('Gesamt über alle Lagerorte; leer = keine Überwachung'),
  },
];
