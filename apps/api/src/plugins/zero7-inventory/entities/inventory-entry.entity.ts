import type { DeepPartial, ID } from '@vendure/core';
import { EntityId, Money, ProductVariant, StockLocation, User, VendureEntity } from '@vendure/core';
import { Check, Column, Entity, Index, ManyToOne } from 'typeorm';

/** Art der Bestandsbewegung. */
export const INVENTORY_ENTRY_TYPES = [
  'receipt', // Wareneingang
  'transfer-out', // Umlagerung: Abgang am Quellort
  'transfer-in', // Umlagerung: Zugang am Zielort
  'adjustment', // Bestandskorrektur mit Grund
  'stocktake', // Differenz aus einer Inventur
  'sale', // Verkauf an der Kasse oder im Shop
  'return', // Rücknahme
] as const;
export type InventoryEntryType = (typeof INVENTORY_ENTRY_TYPES)[number];

/** Grund einer Bestandskorrektur (Spezifikation Phase 2, Abschnitt 5.5). */
export const ADJUSTMENT_REASONS = [
  'damage', // Bruch / Defekt
  'theft', // Diebstahl / Schwund
  'sample', // Muster / Eigenverbrauch
  'miscount', // Zählfehler
  'other', // Sonstiges (Kommentar ist Pflicht)
] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

/**
 * Lagerjournal: eine Zeile pro Bestandsbewegung einer Variante an einem Lagerort.
 *
 * Append-only: Zeilen werden nie geändert oder gelöscht (ein Datenbank-Trigger verhindert es).
 * Berichtigt wird ausschliesslich durch eine Gegenbuchung.
 */
@Entity()
@Index(['productVariantId', 'createdAt'])
@Check('inventory_entry_quantity_not_zero', '"quantity" <> 0')
export class InventoryEntry extends VendureEntity {
  constructor(input?: DeepPartial<InventoryEntry>) {
    super(input);
  }

  @Column('varchar', { length: 20 })
  type: InventoryEntryType;

  /** Nur bei Korrekturen gesetzt. */
  @Column('varchar', { length: 20, nullable: true })
  reason: AdjustmentReason | null;

  @ManyToOne(() => ProductVariant, { onDelete: 'RESTRICT' })
  productVariant: ProductVariant;

  @EntityId()
  productVariantId: ID;

  @Index()
  @ManyToOne(() => StockLocation, { onDelete: 'RESTRICT' })
  stockLocation: StockLocation;

  @EntityId()
  stockLocationId: ID;

  /** Veränderung des Bestands: positiv = Zugang, negativ = Abgang. Nie 0. */
  @Column('int')
  quantity: number;

  /** Bestand der Variante an diesem Lagerort nach der Buchung. */
  @Column('int')
  stockOnHandAfter: number;

  /** Einkaufspreis pro Stück in Rappen exkl. MWST, falls bei der Buchung bekannt. */
  @Money({ nullable: true })
  unitCost: number | null;

  /** Wer gebucht hat. Leer nur bei automatischen Buchungen des Systems. */
  @ManyToOne(() => User, { onDelete: 'RESTRICT', nullable: true })
  user: User | null;

  @EntityId({ nullable: true })
  userId: ID | null;

  /** Beleg, z. B. Nummer des Wareneingangs, der Inventur oder der Bestellung. */
  @Index()
  @Column('varchar', { length: 100, nullable: true })
  reference: string | null;

  @Column('text', { nullable: true })
  comment: string | null;
}
