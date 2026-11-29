import { formatChf, roundTo5Rappen } from '@zero7/shared';
import { useReducer, useState } from 'react';
import { cartReducer, cartTotal, DEMO_CATALOG } from './cart';
import { isValidGtin } from './scanner';
import { useScanner } from './use-scanner';

type Notice = { kind: 'ok' | 'error'; text: string } | null;

const PAYMENT_METHODS = [
  { id: 'twint', label: 'TWINT' },
  { id: 'card', label: 'Karte' },
  { id: 'cash', label: 'Bar' },
  { id: 'voucher', label: 'Gutschein' },
] as const;

/** `active = false`: Ansicht ist ausgeblendet; der Warenkorb bleibt, der Scanner gehört der anderen Ansicht. */
export function Kasse({ active }: { active: boolean }) {
  const [lines, dispatch] = useReducer(cartReducer, []);
  const [notice, setNotice] = useState<Notice>(null);
  const [manual, setManual] = useState('');
  const total = cartTotal(lines);

  function addByCode(code: string) {
    const item = DEMO_CATALOG.find((p) => p.ean === code);
    if (item) {
      dispatch({ type: 'add', item });
      setNotice({ kind: 'ok', text: `${item.name} hinzugefügt` });
    } else {
      setNotice({
        kind: 'error',
        text: isValidGtin(code) ? `Unbekannter Artikel ${code}` : `Ungültiger Code ${code}`,
      });
    }
  }

  useScanner(addByCode, active);

  return (
    <div className="grid h-full grid-cols-[1fr_380px]">
      <section className="flex min-h-0 flex-col border-r border-line">
        <header className="flex items-center justify-between border-b border-line px-6 py-4">
          <h1 className="text-xl font-semibold">
            zero<span className="text-accent">·</span>7 Kasse
          </h1>
          <span className="rounded-full bg-sand px-3 py-1 text-sm text-muted">
            Demo-Modus · Kasse 1
          </span>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {lines.length === 0 ? (
            <div className="grid h-full place-items-center p-10 text-center text-muted">
              <div>
                <p className="text-2xl font-medium text-ink">Bereit zum Scannen</p>
                <p className="mt-2">Artikel scannen oder unten antippen.</p>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {lines.map((l) => (
                <li key={l.ean} className="flex items-center gap-4 px-6 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-medium">{l.name}</p>
                    <p className="text-sm text-muted">{l.variant}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label={`${l.name} eins weniger`}
                      onClick={() => dispatch({ type: 'dec', ean: l.ean })}
                      className="size-12 rounded-full bg-sand text-2xl active:bg-line"
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-lg tabular-nums">{l.qty}</span>
                    <button
                      type="button"
                      aria-label={`${l.name} eins mehr`}
                      onClick={() => dispatch({ type: 'inc', ean: l.ean })}
                      className="size-12 rounded-full bg-sand text-2xl active:bg-line"
                    >
                      +
                    </button>
                  </div>
                  <span className="w-28 text-right text-lg tabular-nums">
                    {formatChf(l.unitPrice)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="border-t border-line p-4">
          <div className="flex gap-2 overflow-x-auto">
            {DEMO_CATALOG.map((p) => (
              <button
                key={p.ean}
                type="button"
                onClick={() => addByCode(p.ean)}
                className="min-h-14 shrink-0 rounded-xl border border-line bg-white px-4 text-left active:bg-sand"
              >
                <span className="block font-medium">{p.name}</span>
                <span className="block text-sm text-muted">{formatChf(p.unitPrice)}</span>
              </button>
            ))}
          </div>
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim()) addByCode(manual.trim());
              setManual('');
            }}
          >
            <label htmlFor="ean" className="sr-only">
              EAN manuell eingeben
            </label>
            <input
              id="ean"
              inputMode="numeric"
              autoComplete="off"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="EAN manuell eingeben"
              className="min-h-12 flex-1 rounded-xl border border-line bg-white px-4"
            />
            <button type="submit" className="min-h-12 rounded-xl bg-ink px-5 text-cream">
              Hinzufügen
            </button>
          </form>
        </footer>
      </section>

      <aside className="flex flex-col bg-white p-6">
        <div role="status" aria-live="polite" className="min-h-12">
          {notice && (
            <p
              className={`rounded-xl px-4 py-3 ${notice.kind === 'ok' ? 'bg-good/10 text-good' : 'bg-bad/10 text-bad'}`}
            >
              {notice.text}
            </p>
          )}
        </div>

        <dl className="mt-auto space-y-2 text-lg">
          <div className="flex justify-between text-muted">
            <dt>Artikel</dt>
            <dd className="tabular-nums">{lines.reduce((n, l) => n + l.qty, 0)}</dd>
          </div>
          <div className="flex justify-between text-3xl font-semibold">
            <dt>Total</dt>
            <dd className="tabular-nums">{formatChf(total)}</dd>
          </div>
          <div className="flex justify-between text-sm text-muted">
            <dt>Bar gerundet</dt>
            <dd className="tabular-nums">{formatChf(roundTo5Rappen(total))}</dd>
          </div>
        </dl>

        <div className="mt-6 grid grid-cols-2 gap-3">
          {PAYMENT_METHODS.map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={lines.length === 0}
              onClick={() =>
                setNotice({
                  kind: 'ok',
                  text: `${m.label}: Zahlungsanbindung folgt in Phase „Ladenkasse“`,
                })
              }
              className="min-h-16 rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-30"
            >
              {m.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={lines.length === 0}
          onClick={() => dispatch({ type: 'clear' })}
          className="mt-3 min-h-12 rounded-2xl border border-line text-muted disabled:opacity-30"
        >
          Verkauf abbrechen
        </button>
      </aside>
    </div>
  );
}
