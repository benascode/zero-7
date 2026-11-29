import gql from 'graphql-tag';

/** Erweiterungen der Admin-API für Artikel & Lager (Spezifikation Phase 2, Abschnitt 5). */
export const adminApiExtensions = gql`
  extend type Query {
    """
    Sucht die Variante zu einem gescannten oder eingetippten Strichcode (GTIN).
    Liefert null, wenn der Code unbekannt ist; ein ungültiger Code (Länge, Prüfziffer) ist ein Fehler.
    Bestand je Lagerort: Feld stockLevels der Variante.
    """
    variantByGtin(gtin: String!): ProductVariant
  }

  """
  Kurzerfassung: entweder ein neuer Artikel (name und categoryId) oder eine weitere Variante
  eines bestehenden Artikels (productId, dazu size/color passend zu dessen Optionen).
  """
  input CaptureProductInput {
    "Bestehender Artikel, an den die Variante angehängt wird"
    productId: ID
    "Name des neuen Artikels (Deutsch)"
    name: String
    "Kategorie des neuen Artikels: Wert der Facette «category»"
    categoryId: ID
    "Weitere Merkmale des neuen Artikels: Marke, Altersgruppe, Saison, Geschlecht"
    facetValueIds: [ID!]
    "Strichcode (GTIN) der Variante; eindeutig. Ohne Angabe wird ein eigener EAN-13 vergeben"
    gtin: String
    "Verkaufspreis in Rappen inkl. MWST"
    price: Money!
    "MWST-Kategorie; ohne Angabe Normalsatz"
    taxCategoryId: ID
    size: String
    color: String
  }

  extend type Mutation {
    """
    Legt per Kurzerfassung einen Entwurf an: an der Kasse sofort verkaufbar, im Onlineshop erst
    nach der Freigabe sichtbar (ADR-0007).
    """
    captureProduct(input: CaptureProductInput!): ProductVariant!
  }
`;
