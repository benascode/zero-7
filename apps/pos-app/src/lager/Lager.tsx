import { isValidGtin, rappen } from '@zero7/shared';
import { useRef, useState, type FormEvent } from 'react';
import { ApiError, errorText } from '../api/client';
import { findVariantByGtin, type User, type Variant } from '../api/inventory';
import { fetchVariantInfo } from '../api/stock';
import { useI18n, type MessageKey } from '../i18n';
import { useScanner } from '../use-scanner';
import { CaptureForm } from './CaptureForm';
import { addLabels, labelCount, type QueuedLabel } from './label-queue';
import { Labels } from './Labels';
import { Stocktakes } from './Stocktakes';

type Section = 'scan' | 'labels' | 'stocktake';
const SECTIONS: { id: Section; label: MessageKey }[] = [
  { id: 'scan', label: 'Scannen' },
  { id: 'labels', label: 'Etiketten' },
  { id: 'stocktake', label: 'Inventur' },
];

type State =
  | { kind: 'idle' }
  | { kind: 'searching'; code: string }
  | { kind: 'found'; variant: Variant; justCaptured?: boolean }
  | { kind: 'unknown'; code: string }
  /** empty `code` = product without a manufacturer code */
  | { kind: 'capture'; code: string };

interface Props {
  /** `false`: the view is hidden, the scanner belongs to the other view. */
  active: boolean;
  user: User;
  /** The API reports «not signed in»: check the session, return to sign-in if needed. */
  onSessionLost: () => void;
}

/**
 * Stock view (specification phase 2): scan capture (5.1), labels (5.2) and stocktakes (5.6).
 * Built for phones first. All sections stay mounted; only the visible one gets the scanner.
 */
export function Lager({ active, user, onSessionLost }: Props) {
  const [section, setSection] = useState<Section>('scan');
  const { t } = useI18n();
  const [labels, setLabels] = useState<QueuedLabel[]>([]);
  // The newest list for additions that finish after an await (scan section).
  const latestLabels = useRef(labels);
  latestLabels.current = labels;
  const canCount = ['CountStock', 'ManageStocktake', 'SuperAdmin'].some((p) =>
    user.permissions.includes(p),
  );
  const sections = SECTIONS.filter((s) => s.id !== 'stocktake' || canCount);
  return (
    <main className="flex h-full flex-col">
      <nav className="flex gap-1 border-b border-line px-4 py-2" aria-label={t('Lager')}>
        {sections.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={section === s.id ? 'page' : undefined}
            onClick={() => setSection(s.id)}
            className={`min-h-11 flex-1 rounded-xl px-3 font-medium ${section === s.id ? 'bg-sand text-ink' : 'text-muted active:bg-sand'}`}
          >
            {t(s.label)}
            {s.id === 'labels' && labels.length > 0 ? ` (${labelCount(labels)})` : ''}
          </button>
        ))}
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto" hidden={section !== 'scan'}>
        <ScanSection
          active={active && section === 'scan'}
          user={user}
          onSessionLost={onSessionLost}
          onLabel={async (variant) => {
            const info = (await fetchVariantInfo([variant.id])).get(variant.id);
            if (!info) return 0;
            const next = addLabels(latestLabels.current, [info], new Map([[info.id, 1]])).queue;
            latestLabels.current = next;
            setLabels(next);
            return labelCount(next);
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" hidden={section !== 'labels'}>
        <Labels
          active={active && section === 'labels'}
          queue={labels}
          onQueue={setLabels}
          onSessionLost={onSessionLost}
        />
      </div>
      {canCount && (
        <div className="min-h-0 flex-1 overflow-y-auto" hidden={section !== 'stocktake'}>
          <Stocktakes
            active={active && section === 'stocktake'}
            user={user}
            onSessionLost={onSessionLost}
          />
        </div>
      )}
    </main>
  );
}

/** Scan capture (5.1): show stock, capture unknown codes, put a variant on the label list. */
function ScanSection({
  active,
  user,
  onSessionLost,
  onLabel,
}: Props & { onLabel: (variant: Variant) => Promise<number> }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [manual, setManual] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { t, tr } = useI18n();
  const canCapture = user.permissions.includes('CaptureProduct');
  // Only the latest lookup may change the display: responses can arrive out of order
  const latestSearch = useRef(0);

  async function search(raw: string) {
    const code = raw.trim();
    if (!code) return;
    setError(null);
    if (!isValidGtin(code)) {
      setState({ kind: 'idle' });
      setError(
        t('Ungültiger Code {code}: Länge oder Prüfziffer stimmt nicht', {
          code,
        }),
      );
      return;
    }
    const search = ++latestSearch.current;
    setState({ kind: 'searching', code });
    try {
      const variant = await findVariantByGtin(code);
      if (search !== latestSearch.current) return;
      setState(variant ? { kind: 'found', variant } : { kind: 'unknown', code });
    } catch (failure) {
      if (search !== latestSearch.current) return;
      setState({ kind: 'idle' });
      setError(errorText(failure, tr));
      if (failure instanceof ApiError && failure.kind === 'forbidden') onSessionLost();
    }
  }

  // The hand scanner works everywhere except in the capture form: there a scan goes into the field.
  useScanner((code) => {
    if (state.kind !== 'capture') void search(code);
  }, active);

  /** Opens the capture form; a lookup still running may no longer replace it. */
  function startCapture(code: string) {
    latestSearch.current++;
    setError(null);
    setState({ kind: 'capture', code });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void search(manual);
    setManual('');
  }

  return (
    <div>
      <div className="mx-auto max-w-xl space-y-4 p-4">
        {state.kind !== 'capture' && (
          <form onSubmit={submit} className="flex gap-2">
            <label htmlFor="code" className="sr-only">
              {t('Strichcode')}
            </label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="off"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder={t('Strichcode scannen oder eintippen')}
              className="min-h-14 min-w-0 flex-1 rounded-xl border border-line bg-white px-4 text-lg"
            />
            <button type="submit" className="min-h-14 rounded-xl bg-ink px-5 text-cream">
              {t('Suchen')}
            </button>
          </form>
        )}

        <div role="status" aria-live="polite">
          {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
          {state.kind === 'searching' && (
            <p className="px-1 text-muted">{t('Suche {code} …', { code: state.code })}</p>
          )}
        </div>

        {state.kind === 'idle' && !error && (
          <p className="px-1 text-muted">
            {t('Artikel scannen, um Bestand zu sehen oder ihn neu zu erfassen.')}
          </p>
        )}

        {state.kind === 'found' && (
          <VariantCard
            variant={state.variant}
            justCaptured={state.justCaptured}
            onLabel={async () => {
              try {
                return await onLabel(state.variant);
              } catch (failure) {
                setError(errorText(failure, tr));
                if (failure instanceof ApiError && failure.kind === 'forbidden') onSessionLost();
                return null;
              }
            }}
          />
        )}

        {state.kind === 'unknown' && (
          <section className="rounded-2xl border border-line bg-white p-4">
            <h2 className="text-lg font-semibold">{t('Unbekannter Code')}</h2>
            <p className="mt-1 tabular-nums text-muted">{state.code}</p>
            {canCapture ? (
              <button
                type="button"
                onClick={() => startCapture(state.code)}
                className="mt-4 min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80"
              >
                {t('Artikel erfassen')}
              </button>
            ) : (
              <p className="mt-3 text-muted">{t('Für die Erfassung fehlt die Berechtigung.')}</p>
            )}
          </section>
        )}

        {state.kind === 'capture' && (
          <CaptureForm
            code={state.code}
            onCancel={() => setState({ kind: 'idle' })}
            onSaved={(variant) => setState({ kind: 'found', variant, justCaptured: true })}
            onSessionLost={onSessionLost}
          />
        )}

        {canCapture && state.kind !== 'capture' && (
          <button
            type="button"
            onClick={() => startCapture('')}
            className="min-h-12 w-full rounded-2xl border border-line text-muted active:bg-sand"
          >
            {t('Artikel ohne Strichcode erfassen')}
          </button>
        )}
      </div>
    </div>
  );
}

function VariantCard({
  variant,
  justCaptured,
  onLabel,
}: {
  variant: Variant;
  justCaptured?: boolean;
  /** Puts the variant on the label list; the new number of labels, or null on failure. */
  onLabel: () => Promise<number | null>;
}) {
  const total = variant.stockLevels.reduce((sum, level) => sum + level.stockOnHand, 0);
  const [labelled, setLabelled] = useState<number | null>(null);
  const { t, tr, chf } = useI18n();
  return (
    <section className="rounded-2xl border border-line bg-white p-4">
      {justCaptured && (
        <p className="mb-3 rounded-xl bg-good/10 px-4 py-3 text-good">
          {t('Als Entwurf erfasst: an der Kasse verkaufbar, im Onlineshop erst nach der Freigabe.')}
        </p>
      )}
      <h2 className="text-xl font-semibold">{variant.name}</h2>
      <p className="mt-1 text-2xl tabular-nums">{chf(rappen(variant.priceWithTax))}</p>
      <p className="mt-1 text-sm tabular-nums text-muted">
        {t('Strichcode')} {variant.customFields.gtin ?? '–'}
      </p>
      <dl className="mt-4 divide-y divide-line border-t border-line">
        {variant.stockLevels.map((level) => (
          <div key={level.stockLocation.id} className="flex justify-between py-3 text-lg">
            <dt>{tr(level.stockLocation.name)}</dt>
            <dd className={`tabular-nums ${level.stockOnHand < 0 ? 'text-bad' : ''}`}>
              {level.stockOnHand}
            </dd>
          </div>
        ))}
        <div className="flex justify-between py-3 text-lg font-semibold">
          <dt>{t('Gesamt')}</dt>
          <dd className="tabular-nums">{total}</dd>
        </div>
      </dl>
      {variant.customFields.gtin && (
        <button
          type="button"
          onClick={() => void onLabel().then(setLabelled)}
          className="mt-3 min-h-12 w-full rounded-2xl border border-line active:bg-sand"
        >
          {labelled === null
            ? t('Etikett drucken')
            : t('Auf der Etikettenliste ({count})', { count: labelled })}
        </button>
      )}
    </section>
  );
}
