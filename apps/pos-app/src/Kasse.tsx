import { parseChf, rappen, roundTo5Rappen } from '@zero7/shared';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, errorText } from './api/client';
import { findVariantByGtin } from './api/inventory';
import {
  closeSession,
  createPairing,
  createReceipt,
  fetchCurrentSession,
  fetchDevice,
  fetchRegisters,
  openSession,
  pairDevice,
  type ClosingReport,
  type ManagedRegister,
  type PaymentMethod,
  type Register,
} from './api/pos';
import { cartReducer, cartTotal } from './cart';
import { useI18n, type MessageKey } from './i18n';
import { msg } from './translate';
import {
  claimPendingSale,
  clearPendingSale,
  loadPendingSale,
  type PendingSale,
} from './pending-sale';
import { registerKind } from './registers';
import { isValidGtin } from './scanner';
import { useScanner } from './use-scanner';

type Notice = { kind: 'ok' | 'error'; text: string } | null;

const PAYMENT_METHODS: ReadonlyArray<{
  id: PaymentMethod;
  label: MessageKey;
  cashOnly?: true;
}> = [
  { id: 'twint', label: 'TWINT' },
  { id: 'card', label: 'Karte' },
  { id: 'cash', label: 'Bar', cashOnly: true },
];

/** Amount input in francs ("200" or "200.50"); empty means 0. */
function toRappen(input: string): number {
  if (!input.trim()) return 0;
  try {
    return parseChf(input);
  } catch {
    throw new ApiError(msg('Ungültiger Betrag, z. B. 200 oder 200.50'), 'input');
  }
}

/** `active = false`: view is hidden; the cart stays, the scanner belongs to the other view. */
export function Kasse({ active, canManage }: { active: boolean; canManage: boolean }) {
  // The register this device is paired with (spec A2); null: not paired yet.
  const [register, setRegister] = useState<Register | null | undefined>(undefined);
  const [code, setCode] = useState('');
  const [registers, setRegisters] = useState<ManagedRegister[]>([]);
  const [sessionId, setSessionId] = useState<string | null | undefined>(undefined);
  // A sale with an unknown outcome is restored after a reload and stays locked (pending-sale.ts).
  const [restored] = useState(() => loadPendingSale());
  const [sale, setSale] = useState<PendingSale | null>(restored);
  const [lines, dispatch] = useReducer(cartReducer, restored?.lines ?? []);
  const [notice, setNotice] = useState<Notice>(null);
  const [manual, setManual] = useState('');
  const { t, tr, chf } = useI18n();
  const [amount, setAmount] = useState('');
  // Number of running requests: several scans can overlap, payment waits for all of them.
  const [pending, setPending] = useState(0);
  const busy = pending > 0;
  const locked = sale !== null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [report, setReport] = useState<ClosingReport | null>(null);
  const total = cartTotal(lines);

  // Again on every visit: another device may have taken over this register meanwhile. A sale
  // with an unknown outcome keeps a known register until it is settled (after a reload the
  // register is still loaded). Only the newest answer counts: a pairing in between wins.
  const deviceRequest = useRef(0);
  const registerKnown = register !== undefined;
  useEffect(() => {
    if (!active || (locked && registerKnown)) return;
    const request = ++deviceRequest.current;
    // Counts as a running request: no payment starts before the binding is confirmed.
    setPending((n) => n + 1);
    fetchDevice()
      .then((device) => {
        if (request !== deviceRequest.current) return;
        setRegister((prev) => (prev && device?.id === prev.id ? prev : device));
      })
      .catch((e: unknown) => {
        if (request !== deviceRequest.current) return;
        // Only the first load is fatal; a failed check on a later visit is a notice.
        if (registerKnown) setNotice({ kind: 'error', text: errorText(e, tr) });
        else setLoadError(errorText(e, tr));
      })
      .finally(() => setPending((n) => n - 1));
    return () => {
      deviceRequest.current++;
    };
  }, [active, locked, registerKnown]);
  const paired = useCallback((r: Register) => {
    deviceRequest.current++;
    setRegister(r);
  }, []);

  // Store management pairs a new device directly with one of the registers.
  // Again on every visit: registers created meanwhile (view Kassen) appear.
  useEffect(() => {
    if (register !== null || !canManage || !active) return;
    let current = true;
    fetchRegisters()
      .then((list) => current && setRegisters(list))
      .catch((e: unknown) => current && setNotice({ kind: 'error', text: errorText(e, tr) }));
    return () => {
      current = false;
    };
  }, [register, canManage, active]);

  // Without a register (e.g. taken over by another device) there is no session either.
  useEffect(() => {
    setSessionId(undefined);
    if (!register) return;
    let current = true;
    fetchCurrentSession()
      .then((s) => current && setSessionId(s?.id ?? null))
      .catch((e: unknown) => current && setLoadError(errorText(e, tr)));
    return () => {
      current = false;
    };
  }, [register]);

  const run = useCallback(
    async (action: () => Promise<void>) => {
      setPending((n) => n + 1);
      try {
        await action();
      } catch (e) {
        setNotice({ kind: 'error', text: errorText(e, tr) });
      } finally {
        setPending((n) => n - 1);
      }
    },
    [tr],
  );

  async function addByCode(code: string) {
    if (!isValidGtin(code)) {
      setNotice({ kind: 'error', text: t('Ungültiger Code {code}', { code }) });
      return;
    }
    await run(async () => {
      const v = await findVariantByGtin(code);
      if (!v) {
        setNotice({
          kind: 'error',
          text: t('Unbekannter Artikel {code}', { code }),
        });
        return;
      }
      dispatch({
        type: 'add',
        item: {
          variantId: v.id,
          name: v.product.name,
          variant: v.name,
          unitPrice: rappen(v.priceWithTax),
        },
      });
      setNotice({
        kind: 'ok',
        text: t('{name} hinzugefügt', { name: v.product.name }),
      });
    });
  }

  useScanner((code) => void addByCode(code), active && !!register && !!sessionId && !locked);

  /**
   * Sends the sale; the cart stays frozen until the outcome is known. Only a rejection of
   * the sale itself unlocks it; no answer, a server error or a lost login keep it for a
   * retry with the same id.
   */
  function pay(payment: PaymentMethod) {
    if (!sessionId || busy) return;
    const current: PendingSale = sale ?? { id: crypto.randomUUID(), sessionId, payment, lines };
    setPending((n) => n + 1);
    claimPendingSale(current)
      .then((claimed) => {
        if (!claimed) {
          setNotice({
            kind: 'error',
            text: t('Eine andere Zahlung ist noch offen (anderer Tab) – dort zuerst abschliessen'),
          });
          return;
        }
        setSale(current);
        return send(current);
      })
      .catch(() =>
        setNotice({
          kind: 'error',
          text: t('Zahlung konnte nicht gespeichert werden'),
        }),
      )
      .finally(() => setPending((n) => n - 1));
  }

  function send(current: PendingSale) {
    return createReceipt({
      id: current.id,
      sessionId: current.sessionId,
      payment: current.payment,
      expectedTotalRappen: cartTotal(current.lines),
      lines: current.lines.map((l) => ({ variantId: l.variantId, quantity: l.qty })),
    })
      .then((receipt) => {
        clearPendingSale(current.id);
        setSale(null);
        dispatch({ type: 'clear' });
        setNotice({
          kind: 'ok',
          text: t('Beleg {number}: {amount} bezahlt', {
            number: receipt.number,
            amount: chf(rappen(receipt.payableRappen)),
          }),
        });
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.kind === 'input') {
          clearPendingSale(current.id);
          setSale(null);
          setNotice({ kind: 'error', text: errorText(e, tr) });
        } else if (e instanceof ApiError && e.kind === 'forbidden') {
          setNotice({
            kind: 'error',
            text: t('{error} – neu anmelden, dann Zahlung erneut senden', {
              error: errorText(e, tr),
            }),
          });
        } else {
          setNotice({
            kind: 'error',
            text: t('{error} – Zahlung unklar, bitte erneut senden', {
              error: errorText(e, tr),
            }),
          });
        }
      });
  }

  if (loadError) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p className="text-bad">{loadError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 min-h-12 rounded-2xl bg-ink px-6 text-cream"
          >
            {t('Neu laden')}
          </button>
        </div>
      </div>
    );
  }

  if (register === undefined) {
    return <p className="grid h-full place-items-center text-muted">{t('Lädt …')}</p>;
  }

  if (register === null) {
    return (
      <form
        className="mx-auto flex h-full max-w-md flex-col justify-center gap-3 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            paired(await pairDevice(code));
            setCode('');
          });
        }}
      >
        <h1 className="text-xl font-semibold">{t('Gerät als Kasse koppeln')}</h1>
        <p className="text-muted">
          {t(
            'Die Filialleitung erzeugt für die Kasse einen Code (15 Minuten gültig). Jedes Gerät ist genau eine Kasse; Bargeld nur an der zentralen Kasse.',
          )}
        </p>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder={t('Code, z. B. ABCD-EFGH-23')}
          autoCapitalize="characters"
          autoComplete="off"
          className="min-h-12 rounded-xl border border-line px-4 font-mono tracking-widest"
        />
        <button
          type="submit"
          disabled={busy || !code.trim()}
          className="min-h-12 rounded-xl bg-ink px-4 font-medium text-cream disabled:opacity-50"
        >
          {t('Koppeln')}
        </button>
        {canManage && registers.length > 0 && (
          <div className="mt-4 flex flex-col gap-2">
            <p className="text-sm text-muted">
              {t('Filialleitung: dieses Gerät direkt koppeln als')}
            </p>
            {registers.map((r) => (
              <button
                key={r.id}
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const pairing = await createPairing(r.id);
                    paired(await pairDevice(pairing.code));
                  })
                }
                className="min-h-14 rounded-xl border border-line bg-white px-4 text-left active:bg-sand"
              >
                <span className="block font-medium">{r.name}</span>
                <span className="block text-sm text-muted">
                  {t(registerKind(r))}
                  {r.paired && ` · ${t('ersetzt das bisher gekoppelte Gerät')}`}
                </span>
              </button>
            ))}
          </div>
        )}
        {notice && <p className="text-bad">{notice.text}</p>}
      </form>
    );
  }

  if (sessionId === undefined) {
    return <p className="grid h-full place-items-center text-muted">{t('Lädt …')}</p>;
  }

  if (sessionId === null) {
    return (
      <form
        className="mx-auto flex h-full max-w-md flex-col justify-center gap-3 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const { id } = await openSession(
              register.id,
              register.cashDrawer ? toRappen(amount) : 0,
            );
            setAmount('');
            setReport(null);
            setNotice(null);
            setSessionId(id);
          });
        }}
      >
        <h1 className="text-xl font-semibold">{t('{name} öffnen', { name: register.name })}</h1>
        {report && (
          <div className="rounded-xl bg-white p-4 text-sm">
            <p className="font-medium">
              {t('Letzter Abschluss: {count} Belege', {
                count: report.receipts,
              })}
            </p>
            <p>
              {t('Bar')} {chf(rappen(report.byPayment.cash))} · {t('Karte')}{' '}
              {chf(rappen(report.byPayment.card))} · TWINT {chf(rappen(report.byPayment.twint))}
            </p>
            {register.cashDrawer && (
              <p className={report.differenceRappen === 0 ? 'text-good' : 'text-bad'}>
                {t('Differenz {amount}', {
                  amount: chf(rappen(report.differenceRappen)),
                })}
              </p>
            )}
          </div>
        )}
        {register.cashDrawer && (
          <>
            <label htmlFor="float">{t('Wechselgeld in der Schublade (CHF)')}</label>
            <input
              id="float"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="min-h-12 rounded-xl border border-line bg-white px-4"
            />
          </>
        )}
        <button
          type="submit"
          disabled={busy}
          className="min-h-14 rounded-2xl bg-ink text-lg font-medium text-cream disabled:opacity-30"
        >
          {t('Kasse öffnen')}
        </button>
        {notice && <p className="text-bad">{notice.text}</p>}
      </form>
    );
  }

  return (
    <div className="grid h-full grid-cols-1 md:grid-cols-[1fr_380px]">
      <section className="flex min-h-0 flex-col border-r border-line">
        <header className="flex items-center justify-between border-b border-line px-6 py-4">
          <h1 className="text-xl font-semibold">
            zero<span className="text-accent">·</span>7 {t('Kasse')}
          </h1>
          <span className="rounded-full bg-sand px-3 py-1 text-sm text-muted">{register.name}</span>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {lines.length === 0 ? (
            <div className="grid h-full place-items-center p-10 text-center text-muted">
              <div>
                <p className="text-2xl font-medium text-ink">{t('Bereit zum Scannen')}</p>
                <p className="mt-2">{t('Artikel scannen oder den Strichcode unten eingeben.')}</p>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {lines.map((l) => (
                <li key={l.variantId} className="flex items-center gap-4 px-6 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-medium">{l.name}</p>
                    <p className="text-sm text-muted">{l.variant}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label={t('{name} eins weniger', { name: l.name })}
                      disabled={locked}
                      onClick={() => dispatch({ type: 'dec', variantId: l.variantId })}
                      className="size-12 rounded-full bg-sand text-2xl active:bg-line disabled:opacity-30"
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-lg tabular-nums">{l.qty}</span>
                    <button
                      type="button"
                      aria-label={t('{name} eins mehr', { name: l.name })}
                      disabled={locked}
                      onClick={() => dispatch({ type: 'inc', variantId: l.variantId })}
                      className="size-12 rounded-full bg-sand text-2xl active:bg-line disabled:opacity-30"
                    >
                      +
                    </button>
                  </div>
                  <span className="w-28 text-right text-lg tabular-nums">{chf(l.unitPrice)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="border-t border-line p-4">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (manual.trim() && !locked) void addByCode(manual.trim());
              setManual('');
            }}
          >
            <label htmlFor="ean" className="sr-only">
              {t('Strichcode manuell eingeben')}
            </label>
            <input
              id="ean"
              inputMode="numeric"
              autoComplete="off"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder={t('Strichcode manuell eingeben')}
              className="min-h-12 flex-1 rounded-xl border border-line bg-white px-4"
            />
            <button
              type="submit"
              disabled={locked}
              className="min-h-12 rounded-xl bg-ink px-5 text-cream disabled:opacity-30"
            >
              {t('Hinzufügen')}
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
            <dt>{t('Artikel')}</dt>
            <dd className="tabular-nums">{lines.reduce((n, l) => n + l.qty, 0)}</dd>
          </div>
          <div className="flex justify-between text-3xl font-semibold">
            <dt>{t('Total')}</dt>
            <dd className="tabular-nums">{chf(total)}</dd>
          </div>
          {register.cashDrawer && (
            <div className="flex justify-between text-sm text-muted">
              <dt>{t('Bar gerundet')}</dt>
              <dd className="tabular-nums">{chf(roundTo5Rappen(total))}</dd>
            </div>
          )}
        </dl>

        {sale && (
          <button
            type="button"
            disabled={busy}
            onClick={() => pay(sale.payment)}
            className="mt-6 min-h-16 rounded-2xl bg-bad text-lg font-medium text-cream disabled:opacity-30"
          >
            {busy ? t('Zahlung läuft …') : t('Zahlung erneut senden')}
          </button>
        )}
        <div className={`mt-6 grid grid-cols-2 gap-3 ${locked ? 'hidden' : ''}`}>
          {PAYMENT_METHODS.filter((m) => !m.cashOnly || register.cashDrawer).map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={lines.length === 0 || busy}
              onClick={() => pay(m.id)}
              className="min-h-16 rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-30"
            >
              {t(m.label)}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={lines.length === 0 || busy || locked}
          onClick={() => dispatch({ type: 'clear' })}
          className="mt-3 min-h-12 rounded-2xl border border-line text-muted disabled:opacity-30"
        >
          {t('Verkauf abbrechen')}
        </button>

        <form
          className="mt-6 flex gap-2 border-t border-line pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const closing = await closeSession(
                sessionId,
                register.cashDrawer ? toRappen(amount) : 0,
              );
              setAmount('');
              setReport(closing);
              setNotice(null);
              setSessionId(null);
            });
          }}
        >
          {register.cashDrawer && (
            <>
              <label htmlFor="counted" className="sr-only">
                {t('Gezähltes Bargeld (CHF)')}
              </label>
              <input
                id="counted"
                inputMode="decimal"
                placeholder={t('Gezählt CHF')}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="min-h-12 w-32 rounded-xl border border-line px-3"
              />
            </>
          )}
          <button
            type="submit"
            disabled={lines.length > 0 || busy}
            className="min-h-12 flex-1 rounded-2xl border border-line text-muted disabled:opacity-30"
          >
            {t('Kasse schliessen')}
          </button>
        </form>
      </aside>
    </div>
  );
}
