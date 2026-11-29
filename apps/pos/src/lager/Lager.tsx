import { formatChf, isValidGtin, rappen } from '@zero7/shared';
import { useRef, useState, type FormEvent } from 'react';
import { ApiError, errorText } from '../api/client';
import { findVariantByGtin, type User, type Variant } from '../api/inventory';
import { useScanner } from '../use-scanner';
import { CaptureForm } from './CaptureForm';

type State =
  | { kind: 'idle' }
  | { kind: 'searching'; code: string }
  | { kind: 'found'; variant: Variant; justCaptured?: boolean }
  | { kind: 'unknown'; code: string }
  /** `code` leer = Artikel ohne Hersteller-Code */
  | { kind: 'capture'; code: string };

interface Props {
  /** `false`: Ansicht ist ausgeblendet, der Scanner gehört der anderen Ansicht. */
  active: boolean;
  user: User;
  /** Die API meldet «nicht angemeldet»: Sitzung prüfen, allenfalls zurück zur Anmeldung. */
  onSessionLost: () => void;
}

/** Lager-Ansicht: Scan-Erfassung (Spezifikation Phase 2, Abschnitt 5.1). Zuerst fürs Smartphone gebaut. */
export function Lager({ active, user, onSessionLost }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [manual, setManual] = useState('');
  const [error, setError] = useState<string | null>(null);
  const canCapture = user.permissions.includes('CaptureProduct');
  // Nur die jüngste Suche darf die Anzeige ändern: Antworten können in anderer Reihenfolge eintreffen
  const latestSearch = useRef(0);

  async function search(raw: string) {
    const code = raw.trim();
    if (!code) return;
    setError(null);
    if (!isValidGtin(code)) {
      setState({ kind: 'idle' });
      setError(`Ungültiger Code ${code}: Länge oder Prüfziffer stimmt nicht`);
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
      setError(errorText(failure));
      if (failure instanceof ApiError && failure.kind === 'forbidden') onSessionLost();
    }
  }

  // Der Handscanner wirkt überall ausser im Erfassungsformular: Dort gehört ein Scan ins Feld.
  useScanner((code) => {
    if (state.kind !== 'capture') void search(code);
  }, active);

  /** Öffnet das Erfassungsformular; eine noch laufende Suche darf es nicht mehr ersetzen. */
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
    <main className="h-full overflow-y-auto">
      <div className="mx-auto max-w-xl space-y-4 p-4">
        {state.kind !== 'capture' && (
          <form onSubmit={submit} className="flex gap-2">
            <label htmlFor="code" className="sr-only">
              Strichcode
            </label>
            <input
              id="code"
              inputMode="numeric"
              autoComplete="off"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="Strichcode scannen oder eintippen"
              className="min-h-14 min-w-0 flex-1 rounded-xl border border-line bg-white px-4 text-lg"
            />
            <button type="submit" className="min-h-14 rounded-xl bg-ink px-5 text-cream">
              Suchen
            </button>
          </form>
        )}

        <div role="status" aria-live="polite">
          {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
          {state.kind === 'searching' && <p className="px-1 text-muted">Suche {state.code} …</p>}
        </div>

        {state.kind === 'idle' && !error && (
          <p className="px-1 text-muted">
            Artikel scannen, um Bestand zu sehen oder ihn neu zu erfassen.
          </p>
        )}

        {state.kind === 'found' && (
          <VariantCard variant={state.variant} justCaptured={state.justCaptured} />
        )}

        {state.kind === 'unknown' && (
          <section className="rounded-2xl border border-line bg-white p-4">
            <h2 className="text-lg font-semibold">Unbekannter Code</h2>
            <p className="mt-1 tabular-nums text-muted">{state.code}</p>
            {canCapture ? (
              <button
                type="button"
                onClick={() => startCapture(state.code)}
                className="mt-4 min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80"
              >
                Artikel erfassen
              </button>
            ) : (
              <p className="mt-3 text-muted">Für die Erfassung fehlt die Berechtigung.</p>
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
            Artikel ohne Strichcode erfassen
          </button>
        )}
      </div>
    </main>
  );
}

function VariantCard({ variant, justCaptured }: { variant: Variant; justCaptured?: boolean }) {
  const total = variant.stockLevels.reduce((sum, level) => sum + level.stockOnHand, 0);
  return (
    <section className="rounded-2xl border border-line bg-white p-4">
      {justCaptured && (
        <p className="mb-3 rounded-xl bg-good/10 px-4 py-3 text-good">
          Als Entwurf erfasst: an der Kasse verkaufbar, im Onlineshop erst nach der Freigabe.
        </p>
      )}
      <h2 className="text-xl font-semibold">{variant.name}</h2>
      <p className="mt-1 text-2xl tabular-nums">{formatChf(rappen(variant.priceWithTax))}</p>
      <p className="mt-1 text-sm tabular-nums text-muted">
        Strichcode {variant.customFields.gtin ?? '–'}
      </p>
      <dl className="mt-4 divide-y divide-line border-t border-line">
        {variant.stockLevels.map((level) => (
          <div key={level.stockLocation.id} className="flex justify-between py-3 text-lg">
            <dt>{level.stockLocation.name}</dt>
            <dd className={`tabular-nums ${level.stockOnHand < 0 ? 'text-bad' : ''}`}>
              {level.stockOnHand}
            </dd>
          </div>
        ))}
        <div className="flex justify-between py-3 text-lg font-semibold">
          <dt>Gesamt</dt>
          <dd className="tabular-nums">{total}</dd>
        </div>
      </dl>
    </section>
  );
}
