import { rappen, type Rappen } from './money.js';

/**
 * Gleitender Durchschnitt des Einkaufspreises nach einem Wareneingang
 * (Spezifikation Phase 2, Abschnitt 5.3). Beträge in Rappen exkl. MWST.
 *
 * - Ohne bisherigen Durchschnitt oder bei Bestand ≤ 0 gilt der neue Einkaufspreis.
 * - Sonst gewichtetes Mittel, kaufmännisch auf ganze Rappen gerundet.
 */
export function movingAverageCost(
  stockBefore: number,
  averageBefore: Rappen | null,
  receivedQuantity: number,
  unitCost: Rappen,
): Rappen {
  if (!Number.isSafeInteger(stockBefore)) {
    throw new RangeError(`Bestand muss eine ganze Zahl sein, erhalten: ${stockBefore}`);
  }
  if (!Number.isSafeInteger(receivedQuantity) || receivedQuantity <= 0) {
    throw new RangeError(`Eingangsmenge muss eine positive ganze Zahl sein: ${receivedQuantity}`);
  }
  if (unitCost < 0) {
    throw new RangeError(`Einkaufspreis darf nicht negativ sein: ${unitCost}`);
  }
  if (averageBefore === null || stockBefore <= 0) {
    return unitCost;
  }
  const total = stockBefore * averageBefore + receivedQuantity * unitCost;
  return rappen(Math.round(total / (stockBefore + receivedQuantity)));
}

/** Lagerwert einer Variante: Bestand × Durchschnitts-Einkaufspreis. Negative Bestände zählen als 0. */
export function stockValue(stockOnHand: number, averageCost: Rappen | null): Rappen | null {
  if (averageCost === null) return null;
  return rappen(Math.max(stockOnHand, 0) * averageCost);
}
