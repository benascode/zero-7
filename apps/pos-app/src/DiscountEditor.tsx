import type { Discount } from '@zero7/shared';
import { useState } from 'react';
import { parseDiscount } from './cart';
import { useI18n } from './i18n';

/** Inline form for a discount in percent or francs, on a line or the whole receipt. */
export function DiscountEditor({
  label,
  value,
  onApply,
}: {
  label: string;
  value?: Discount;
  onApply: (discount: Discount | undefined) => void;
}) {
  const { t } = useI18n();
  const [unit, setUnit] = useState<'percent' | 'chf'>(value?.kind === 'amount' ? 'chf' : 'percent');
  const [text, setText] = useState(
    value ? String((value.kind === 'percent' ? value.basisPoints : value.rappen) / 100) : '',
  );
  const parsed = parseDiscount(text, unit);
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed) onApply(parsed);
      }}
    >
      <input
        aria-label={t('Rabatt')}
        inputMode="decimal"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="min-h-11 w-24 rounded-xl border border-line bg-white px-3 tabular-nums"
      />
      <select
        aria-label={t('Einheit')}
        value={unit}
        onChange={(e) => setUnit(e.target.value as 'percent' | 'chf')}
        className="min-h-11 rounded-xl border border-line bg-white px-2"
      >
        <option value="percent">%</option>
        <option value="chf">CHF</option>
      </select>
      <button
        type="submit"
        disabled={!parsed}
        className="min-h-11 rounded-xl bg-ink px-4 text-cream disabled:opacity-30"
      >
        {t('Anwenden')}
      </button>
      {value && (
        <button
          type="button"
          onClick={() => onApply(undefined)}
          className="min-h-11 rounded-xl border border-line px-4 text-muted"
        >
          {t('Entfernen')}
        </button>
      )}
    </form>
  );
}
