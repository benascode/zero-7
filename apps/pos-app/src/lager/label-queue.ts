import type { VariantInfo } from '../api/stock';
import type { Label } from '../pdf/labels';

/** A variant on the label list with the number of copies. */
export interface QueuedLabel extends Label {
  id: string;
  copies: number;
}

/** At most 100 sheets per PDF: a typo in a quantity must not freeze the device. */
export const MAX_LABELS = 2400;

export function labelCount(queue: QueuedLabel[]): number {
  return queue.reduce((sum, l) => sum + l.copies, 0);
}

/**
 * Adds variants with their copies (a variant already on the list gets more copies). Variants
 * without a barcode cannot be labelled and are returned by name; the total is capped, and
 * the copies left out by the cap are counted in `omitted`.
 */
export function addLabels(
  queue: QueuedLabel[],
  infos: VariantInfo[],
  copies: Map<string, number>,
): { queue: QueuedLabel[]; skipped: string[]; omitted: number } {
  const next = queue.map((l) => ({ ...l }));
  const skipped: string[] = [];
  let omitted = 0;
  let room = MAX_LABELS - labelCount(next);
  for (const info of infos) {
    const requested = Math.max(0, copies.get(info.id) ?? 1);
    const wanted = Math.min(requested, room);
    if (!info.gtin) {
      skipped.push([info.name, info.detail].filter(Boolean).join(' '));
      continue;
    }
    omitted += requested - wanted;
    if (wanted <= 0) continue;
    room -= wanted;
    const existing = next.find((l) => l.id === info.id);
    if (existing) existing.copies += wanted;
    else
      next.push({
        id: info.id,
        gtin: info.gtin,
        name: info.name,
        detail: info.detail,
        price: info.priceWithTax,
        copies: wanted,
      });
  }
  return { queue: next, skipped, omitted };
}
