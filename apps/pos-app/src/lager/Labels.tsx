import { isValidGtin, rappen } from '@zero7/shared';
import { useRef, useState, type FormEvent } from 'react';
import { ApiError, errorText } from '../api/client';
import { findVariantByGtin } from '../api/inventory';
import { fetchReceiptLines, fetchVariantInfo, type VariantInfo } from '../api/stock';
import { download } from '../pdf/pdf';
import { LABELS_PER_SHEET, labelsPdf } from '../pdf/labels';
import { useI18n } from '../i18n';
import { useScanner } from '../use-scanner';
import { addLabels, labelCount, MAX_LABELS, type QueuedLabel } from './label-queue';
import { MissedScans } from './MissedScans';

interface Props {
  active: boolean;
  queue: QueuedLabel[];
  onQueue: (queue: QueuedLabel[]) => void;
  onSessionLost: () => void;
}

/** Labels for A4 sheets (spec 5.2): scanned variants with a quantity or a whole goods receipt. */
export function Labels({ active, queue, onQueue, onSessionLost }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { t, tr, chf } = useI18n();
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [reference, setReference] = useState('');
  const [start, setStart] = useState(1);
  // The newest queue for lookups that finish after a re-render, and one scan after the
  // other: the scanner keeps listening while a lookup runs, no scan is lost.
  const latest = useRef(queue);
  latest.current = queue;
  const scans = useRef<Promise<void>>(Promise.resolve());

  function fail(failure: unknown) {
    setError(errorText(failure, tr));
    if (failure instanceof ApiError && failure.kind === 'forbidden') onSessionLost();
  }

  // Scanned codes that did not make it onto the list: kept until seen, print waits.
  const [missed, setMissed] = useState<string[]>([]);
  const miss = (item: string) => setMissed((m) => [...m, item]);

  function add(infos: VariantInfo[], copies: Map<string, number>) {
    const { queue: next, skipped, omitted } = addLabels(latest.current, infos, copies);
    latest.current = next;
    onQueue(next);
    if (skipped.length > 0) miss(t('Ohne Strichcode: {names}', { names: skipped.join(', ') }));
    if (omitted > 0) {
      miss(
        t('{count} Etiketten über der Grenze von {max} pro PDF', {
          count: omitted,
          max: MAX_LABELS,
        }),
      );
    }
    setNotice(t('{count} Artikel übernommen', { count: infos.length - skipped.length }));
  }

  async function addCode(raw: string) {
    const gtin = raw.trim();
    if (!gtin) return;
    setError(null);
    setNotice(null);
    if (!isValidGtin(gtin)) {
      miss(t('{code}: ungültiger Code (Länge oder Prüfziffer)', { code: gtin }));
      return;
    }
    setBusy(true);
    try {
      const variant = await findVariantByGtin(gtin);
      if (!variant) {
        miss(t('{code}: unbekannter Code', { code: gtin }));
        return;
      }
      const info = (await fetchVariantInfo([variant.id])).get(variant.id);
      if (info) add([info], new Map([[info.id, 1]]));
      else miss(t('{code}: Artikel nicht gefunden', { code: gtin }));
    } catch (failure) {
      miss(`${gtin}: ${errorText(failure, tr)}`);
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function addReceipt(ref: string) {
    if (!ref) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const lines = await fetchReceiptLines(ref);
      const infos = await fetchVariantInfo(lines.map((l) => l.variantId));
      add(
        lines.map((l) => infos.get(l.variantId)).filter((i): i is VariantInfo => !!i),
        new Map(lines.map((l) => [l.variantId, Math.max(0, l.quantity)])),
      );
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  const [pending, setPending] = useState(0);
  /** Every addition (scanner, typed code, receipt) one after the other; print waits. */
  function enqueue(work: () => Promise<void>) {
    setPending((n) => n + 1);
    scans.current = scans.current.then(work).finally(() => setPending((n) => n - 1));
  }
  useScanner((scanned) => enqueue(() => addCode(scanned)), active);

  /** Copies of one row; the limit applies to the whole PDF, not per row. */
  function setCopies(id: string, copies: number) {
    const others = labelCount(queue.filter((l) => l.id !== id));
    const allowed = Math.max(0, Math.min(copies, MAX_LABELS - others));
    onQueue(
      queue.map((l) => (l.id === id ? { ...l, copies: allowed } : l)).filter((l) => l.copies > 0),
    );
  }

  function print() {
    const labels = queue.flatMap((l) => Array<QueuedLabel>(l.copies).fill(l));
    const date = new Date().toISOString().slice(0, 10);
    download(labelsPdf(labels, start - 1), `etiketten-${date}.pdf`, 'application/pdf');
  }

  const total = labelCount(queue);
  const sheets = Math.ceil((total + start - 1) / LABELS_PER_SHEET);

  return (
    <div className="mx-auto max-w-xl space-y-4 p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const typed = code;
          enqueue(() => addCode(typed));
          setCode('');
        }}
        className="flex gap-2"
      >
        <label htmlFor="label-code" className="sr-only">
          {t('Strichcode')}
        </label>
        <input
          id="label-code"
          inputMode="numeric"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={t('Artikel scannen oder eintippen')}
          className="min-h-14 min-w-0 flex-1 rounded-xl border border-line bg-white px-4 text-lg"
        />
        <button
          type="submit"
          disabled={busy}
          className="min-h-14 rounded-xl bg-ink px-5 text-cream"
        >
          {t('Hinzufügen')}
        </button>
      </form>

      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          const ref = reference.trim();
          enqueue(() => addReceipt(ref));
          setReference('');
        }}
        className="flex gap-2"
      >
        <label htmlFor="label-receipt" className="sr-only">
          {t('Wareneingang')}
        </label>
        <input
          id="label-receipt"
          autoComplete="off"
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder={t('Alle aus Wareneingang (Referenz)')}
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-white px-4"
        />
        <button
          type="submit"
          disabled={busy}
          className="min-h-12 rounded-xl border border-line px-4 active:bg-sand"
        >
          {t('Übernehmen')}
        </button>
      </form>

      <div role="status" aria-live="polite">
        {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
        {notice && !error && <p className="px-1 text-muted">{notice}</p>}
      </div>

      {queue.length === 0 ? (
        <p className="px-1 text-muted">
          {t('Noch keine Etiketten. Artikel scannen oder einen Wareneingang übernehmen.')}
        </p>
      ) : (
        <section className="rounded-2xl border border-line bg-white">
          <ul className="divide-y divide-line">
            {queue.map((l) => (
              <li key={l.id} className="flex items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{l.name}</p>
                  <p className="truncate text-sm text-muted">
                    {[l.detail, chf(rappen(l.price)), l.gtin].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={t('{name}: ein Etikett weniger', {
                    name: l.name,
                  })}
                  onClick={() => setCopies(l.id, l.copies - 1)}
                  className="size-11 rounded-xl border border-line text-xl active:bg-sand"
                >
                  −
                </button>
                <span className="w-8 text-center tabular-nums">{l.copies}</span>
                <button
                  type="button"
                  aria-label={t('{name}: ein Etikett mehr', { name: l.name })}
                  onClick={() => setCopies(l.id, l.copies + 1)}
                  className="size-11 rounded-xl border border-line text-xl active:bg-sand"
                >
                  +
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {queue.length > 0 && (
        <section className="space-y-3">
          <label className="flex items-center justify-between gap-3">
            <span>
              {t('Erstes freies Etikett auf dem Bogen (1–{max})', {
                max: LABELS_PER_SHEET,
              })}
            </span>
            <input
              type="number"
              min={1}
              max={LABELS_PER_SHEET}
              value={start}
              onChange={(e) =>
                setStart(Math.min(LABELS_PER_SHEET, Math.max(1, Number(e.target.value) || 1)))
              }
              className="min-h-12 w-20 rounded-xl border border-line bg-white px-3 text-center tabular-nums"
            />
          </label>
          <MissedScans items={missed} onSeen={() => setMissed([])} />
          <button
            type="button"
            onClick={print}
            disabled={pending > 0 || missed.length > 0}
            className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-60"
          >
            {sheets === 1
              ? t('PDF erstellen ({total} Etiketten, 1 Bogen)', { total })
              : t('PDF erstellen ({total} Etiketten, {sheets} Bögen)', {
                  total,
                  sheets,
                })}
          </button>
          <button
            type="button"
            onClick={() => onQueue([])}
            disabled={pending > 0}
            className="min-h-12 w-full rounded-2xl border border-line text-muted active:bg-sand"
          >
            {t('Liste leeren')}
          </button>
          <p className="text-sm text-muted">
            {t('A4-Bogen 3 × 8 Etiketten à 70 × 37 mm, ohne Rand.')}
          </p>
        </section>
      )}
    </div>
  );
}
