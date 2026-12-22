import { useI18n } from '../i18n';

/** Codes that were scanned but not taken over; they stay until the operator has seen them. */
export function MissedScans({ items, onSeen }: { items: string[]; onSeen: () => void }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl bg-bad/10 px-4 py-3 text-bad" aria-live="polite">
      <h3 className="font-medium">{t('Nicht übernommen ({count})', { count: items.length })}</h3>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onSeen}
        className="min-h-11 rounded-xl border border-bad/40 px-4 text-sm font-medium"
      >
        {t('Gesehen')}
      </button>
    </section>
  );
}
