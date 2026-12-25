import {
  exceedsDiscountLimit,
  parseChf,
  rappen,
  roundTo5Rappen,
  type Discount,
} from '@zero7/shared';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, errorText } from './api/client';
import { findVariantByGtin } from './api/inventory';
import {
  retryReader,
  cancelPayment,
  closeSession,
  createPairing,
  createReceipt,
  fetchPayment,
  fetchSessionCash,
  unpairDevice,
  type SessionCash,
  fetchSettings,
  presentTestCard,
  startPayment,
  type PaymentState,
  type PosSettings,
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
import { cartReducer, cartTotal, cartTotals } from './cart';
import { CashPanel, ClosingPanel } from './CashPanels';
import { DiscountEditor } from './DiscountEditor';
import { PaymentPanel } from './PaymentPanel';
import { ReceiptView } from './ReceiptView';
import { Refunds } from './Refunds';
import { loadPendingRefund, PENDING_REFUND_KEY } from './pending-refund';
import { useI18n, type MessageKey } from './i18n';
import { msg } from './translate';
import {
  claimPendingSale,
  clearPendingSale,
  loadPendingSale,
  type PendingSale,
} from './pending-sale';
import { pairingCodeFrom, registerKind } from './registers';
import { isValidGtin } from './scanner';
import { useScanner } from './use-scanner';
import { applyUpdate, setIdleCheck, useUpdateReady } from './app-update';

type Notice = { kind: 'ok' | 'error'; text: string } | null;

/** Suggestions; any other reason can be typed. */
const DISCOUNT_REASONS: readonly MessageKey[] = [
  'Treuerabatt',
  'Mängel',
  'Personalrabatt',
  'Aktion',
];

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
  const [receiptDiscount, setReceiptDiscount] = useState<Discount | undefined>(restored?.discount);
  const [reason, setReason] = useState(restored?.reason ?? '');
  // Line (variant id) or 'receipt' whose discount is being edited.
  const [editing, setEditing] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'receipts' | 'return' | null>(null);
  // The last receipt of this till (to print or mail it) and the one shown.
  const [lastReceipt, setLastReceipt] = useState<string | null>(null);
  const [shownReceipt, setShownReceipt] = useState<string | null>(null);
  // A refund with an unknown outcome (pending-refund.ts) keeps the session open.
  const [refundPending, setRefundPending] = useState(false);
  const closeDialog = () => setDialog(null);
  const [discountLimit, setDiscountLimit] = useState<number | null>(null);
  // Card/TWINT through Stripe (else booked as paid on an external terminal).
  const [settings, setSettings] = useState<PosSettings | null>(null);
  const viaStripe = settings?.cardPayments === 'stripe';
  // The card or TWINT payment of the pending sale while it runs.
  const [payment, setPayment] = useState<PaymentState | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [manual, setManual] = useState('');
  const { t, tr, chf } = useI18n();
  const [amount, setAmount] = useState('');
  // Number of running requests: several scans can overlap, payment waits for all of them.
  const [pending, setPending] = useState(0);
  const busy = pending > 0;
  const locked = sale !== null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const updateWaiting = useUpdateReady();
  const [report, setReport] = useState<ClosingReport | null>(null);
  // Cash sale: the amount handed over is entered before the sale is booked.
  const [cashOpen, setCashOpen] = useState(false);
  // Closing as its own step: the expected cash is shown before the drawer is counted.
  const [closing, setClosing] = useState<SessionCash | 'loading' | null>(null);
  // Between sales: the only moment a new version may reload the till.
  const betweenSales =
    lines.length === 0 &&
    !locked &&
    !busy &&
    !cashOpen &&
    !refundPending &&
    payment === null &&
    dialog === null &&
    closing === null &&
    shownReceipt === null;
  const idleNow = useRef(betweenSales);
  idleNow.current = betweenSales;
  useEffect(() => setIdleCheck(() => idleNow.current), []);
  const totals = cartTotals(lines, receiptDiscount);
  const total = rappen(totals?.totalRappen ?? 0);
  // A changed sale ends the cash entry, articles in the cart end the closing: their amounts are stale.
  useEffect(() => setCashOpen(false), [total]);
  useEffect(() => {
    if (lines.length > 0) setClosing(null);
  }, [lines.length]);
  // Any discount entered needs a reason, also one that rounds to nothing.
  const discounted = receiptDiscount !== undefined || lines.some((l) => l.discount);
  // The pos service enforces the limit; the till only warns cashiers in advance.
  const overLimit =
    !canManage &&
    discountLimit !== null &&
    totals !== null &&
    exceedsDiscountLimit(totals, Math.round(discountLimit * 100));
  const resetDiscounts = () => {
    setReceiptDiscount(undefined);
    setReason('');
    setEditing(null);
  };

  // Again when the dialog closes and when another tab of the till changes it.
  const registerId = register?.id;
  useEffect(() => {
    if (!registerId) return;
    const check = () => setRefundPending(loadPendingRefund(registerId) !== null);
    check();
    const onStorage = (e: StorageEvent) => {
      if (e.key === PENDING_REFUND_KEY || e.key === null) check();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [registerId, dialog]);

  // An empty cart (last unit removed, sale done or cancelled) starts without discounts.
  useEffect(() => {
    if (lines.length > 0) return;
    setReceiptDiscount(undefined);
    setReason('');
    setEditing(null);
  }, [lines.length]);

  // Until the settings are known card and TWINT wait; a failed load is retried.
  const [settingsAttempt, setSettingsAttempt] = useState(0);
  useEffect(() => {
    if (!sessionId) return;
    let current = true;
    let timer: number | undefined;
    fetchSettings().then(
      (s) => {
        if (!current) return;
        setDiscountLimit(s.discountLimitPercent);
        setSettings(s);
      },
      () => {
        if (!current) return;
        setDiscountLimit(null);
        setNotice({
          kind: 'error',
          text: t('Einstellungen der Kasse nicht geladen – neuer Versuch …'),
        });
        timer = window.setTimeout(() => setSettingsAttempt((n) => n + 1), 5000);
      },
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [sessionId, settingsAttempt]);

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
        // Same register: keep the object unless something changed (e.g. a reader connected).
        setRegister((prev) =>
          prev && device?.id === prev.id && device.cardReader === prev.cardReader ? prev : device,
        );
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
    // A failed attempt before must not stay on screen.
    setNotice(null);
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

  useScanner(
    (code) => void addByCode(code),
    active && !!register && !!sessionId && !locked && dialog === null && shownReceipt === null,
  );

  /**
   * Sends the sale; the cart stays frozen until the outcome is known. Only a rejection of
   * the sale itself unlocks it; no answer, a server error or a lost login keep it for a
   * retry with the same id.
   */
  function pay(payment: PaymentMethod, tenderedRappen?: number) {
    if (!sessionId || busy) return;
    const current: PendingSale = sale ?? {
      id: crypto.randomUUID(),
      sessionId,
      payment,
      lines,
      ...(receiptDiscount && { discount: receiptDiscount }),
      ...(discounted && { reason: reason.trim() }),
      ...(tenderedRappen !== undefined && { tenderedRappen }),
    };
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

  /** The sale as the pos service gets it, for the payment and for the receipt. */
  function saleRequest(current: PendingSale) {
    return {
      id: current.id,
      sessionId: current.sessionId,
      payment: current.payment,
      expectedTotalRappen: cartTotal(current.lines, current.discount),
      lines: current.lines.map((l) => ({
        variantId: l.variantId,
        quantity: l.qty,
        ...(l.discount && { discount: l.discount }),
      })),
      ...(current.discount && { discount: current.discount }),
      ...(current.reason && { reason: current.reason }),
      ...(current.payment === 'cash' &&
        current.tenderedRappen !== undefined && { tenderedRappen: current.tenderedRappen }),
    };
  }

  /**
   * Card/TWINT through Stripe: starts (or, same id, resumes) the payment; the receipt is
   * booked once it succeeded (the polling below). Cash and external terminals book at once.
   */
  function send(current: PendingSale) {
    // How card/TWINT run is known only with the settings (buttons wait for them).
    if (!settings && current.payment !== 'cash') return Promise.resolve();
    if (viaStripe && current.payment !== 'cash') {
      return startPayment(saleRequest(current))
        .then((state) => settle(current, state))
        .catch((e: unknown) => failed(current, e));
    }
    return book(current);
  }

  // The sale whose payment is shown: late answers for another sale are ignored.
  const currentSale = useRef<string | null>(null);
  useEffect(() => {
    currentSale.current = sale?.id ?? null;
  }, [sale]);

  /** A payment state: booked → done; failed → the sale is open again; else keep polling. */
  function settle(current: PendingSale, state: PaymentState) {
    if (state.receiptId !== current.id || currentSale.current !== current.id) return;
    if (state.status === 'succeeded' && state.receipt) {
      setPayment(null);
      done(current, state.receipt);
      return;
    }
    if (state.status === 'failed') {
      setPayment(null);
      clearPendingSale(current.id);
      setSale(null);
      setNotice({
        kind: 'error',
        text:
          state.error === 'canceled'
            ? t('Zahlung abgebrochen')
            : t('Zahlung abgelehnt: {error}', { error: state.error ?? '' }),
      });
      return;
    }
    setPayment(state);
  }

  // Polls a running payment; the sale (with its id) stays locked meanwhile.
  const paymentId = payment?.status === 'pending' ? payment.receiptId : null;
  useEffect(() => {
    if (!paymentId || !sale || sale.id !== paymentId) return;
    let stopped = false;
    const timer = window.setTimeout(() => {
      fetchPayment(paymentId)
        .then((state) => {
          if (stopped) return;
          // Same state: poll again (a new object restarts this effect).
          if (state.status === 'pending') setPayment({ ...state });
          else settle(sale, state);
        })
        .catch(() => !stopped && setPayment((p) => (p ? { ...p } : p)));
    }, 1500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [payment, paymentId, sale]);

  function failed(current: PendingSale, e: unknown) {
    if (e instanceof ApiError && e.kind === 'input') {
      setPayment(null);
      clearPendingSale(current.id);
      setSale(null);
      setNotice({ kind: 'error', text: errorText(e, tr) });
    } else {
      setNotice({
        kind: 'error',
        text: t('{error} – Zahlung unklar, bitte erneut senden', { error: errorText(e, tr) }),
      });
    }
  }

  function stopPayment() {
    if (!sale || !payment) return;
    const current = sale;
    setPending((n) => n + 1);
    cancelPayment(current.id)
      .then((state) => settle(current, state))
      .catch((e: unknown) => {
        // Not cancelled (reader busy, no connection): the payment may still succeed, so
        // the sale stays locked and the state is asked again.
        setNotice({
          kind: 'error',
          text: t('{error} – Zahlung läuft weiter', { error: errorText(e, tr) }),
        });
        setPayment((p) => (p ? { ...p } : p));
      })
      .finally(() => setPending((n) => n - 1));
  }

  function resendToReader() {
    if (!sale || !payment) return;
    const current = sale;
    setPending((n) => n + 1);
    retryReader(current.id)
      .then((state) => settle(current, state))
      .catch((e: unknown) => setNotice({ kind: 'error', text: errorText(e, tr) }))
      .finally(() => setPending((n) => n - 1));
  }

  function testCard(outcome: 'approve' | 'decline') {
    if (!sale || !payment) return;
    const current = sale;
    setPending((n) => n + 1);
    presentTestCard(current.id, outcome)
      .then((state) => settle(current, state))
      .catch((e: unknown) => setNotice({ kind: 'error', text: errorText(e, tr) }))
      .finally(() => setPending((n) => n - 1));
  }

  /** The sale is booked: clear the cart and show the receipt. */
  function done(
    current: PendingSale,
    receipt: { number: string; payableRappen: number; tenderedRappen?: number },
  ) {
    clearPendingSale(current.id);
    setSale(null);
    dispatch({ type: 'clear' });
    resetDiscounts();
    setLastReceipt(receipt.number);
    // From the receipt (stored with it); a pos service before 0009 returns none: the sale's own.
    const tendered = receipt.tenderedRappen ?? current.tenderedRappen;
    const change =
      current.payment === 'cash' && tendered !== undefined
        ? tendered - receipt.payableRappen
        : null;
    const params = {
      number: receipt.number,
      amount: chf(rappen(receipt.payableRappen)),
    };
    setNotice({
      kind: 'ok',
      text:
        change !== null && change > 0
          ? t('Beleg {number}: {amount} bezahlt · Rückgeld {change}', {
              ...params,
              change: chf(rappen(change)),
            })
          : t('Beleg {number}: {amount} bezahlt', params),
    });
  }

  function book(current: PendingSale) {
    return createReceipt(saleRequest(current))
      .then((receipt) => done(current, receipt))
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
        className="mx-auto flex h-full max-w-md flex-col justify-center-safe gap-3 overflow-y-auto p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            paired(await pairDevice(pairingCodeFrom(code)));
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
          onPaste={(e) => {
            // A whole pasted note: keep only the code; several lines never flatten into one.
            const text = e.clipboardData.getData('text');
            const pasted = pairingCodeFrom(text);
            if (/^[A-Z0-9]{10}$/.test(pasted)) {
              e.preventDefault();
              setCode(pasted);
            } else if (/[\r\n]/.test(text)) {
              e.preventDefault();
              setCode(text.replace(/\s+/g, ' ').trim());
            }
          }}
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
        className="mx-auto flex h-full max-w-md flex-col justify-center-safe gap-3 overflow-y-auto p-6"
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
            {(report.refunds ?? 0) > 0 && (
              <p>{t('{count} Rückerstattungen', { count: report.refunds ?? 0 })}</p>
            )}
            {(report.discountRappen ?? 0) !== 0 && (
              <p>{t('Rabatte {amount}', { amount: chf(rappen(report.discountRappen ?? 0)) })}</p>
            )}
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
        {canManage && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await unpairDevice();
                deviceRequest.current++;
                setReport(null);
                setNotice(null);
                setRegister(null);
              })
            }
            className="min-h-12 rounded-2xl border border-line text-muted disabled:opacity-30"
          >
            {t('Gerät lösen oder andere Kasse wählen')}
          </button>
        )}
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
        {updateWaiting && betweenSales && (
          // Only between sales: a reload must not interrupt a sale or a payment.
          <div className="flex items-center justify-between gap-4 border-b border-line bg-sand px-6 py-3">
            <p>{t('Neue Version verfügbar')}</p>
            <button
              type="button"
              onClick={applyUpdate}
              className="min-h-11 rounded-xl bg-ink px-4 text-sm font-medium text-cream"
            >
              {t('Neu laden')}
            </button>
          </div>
        )}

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
              {lines.map((l, i) => (
                <li key={l.variantId} className="space-y-2 px-6 py-4">
                  <div className="flex items-center gap-4">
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
                    <button
                      type="button"
                      aria-label={t('Rabatt auf {name}', { name: l.name })}
                      aria-pressed={editing === l.variantId}
                      disabled={locked}
                      onClick={() => setEditing(editing === l.variantId ? null : l.variantId)}
                      className={`min-h-11 rounded-xl border px-3 text-sm disabled:opacity-30 ${l.discount ? 'border-accent text-accent' : 'border-line text-muted'}`}
                    >
                      %
                    </button>
                    <span className="w-28 text-right tabular-nums">
                      {l.discount && totals ? (
                        <>
                          <span className="block text-sm text-muted line-through">
                            {chf(rappen(l.unitPrice * l.qty))}
                          </span>
                          <span className="block text-lg">
                            {chf(
                              rappen(
                                (totals.lines.at(i)?.grossRappen ?? 0) -
                                  (totals.lines.at(i)?.lineDiscountRappen ?? 0),
                              ),
                            )}
                          </span>
                        </>
                      ) : (
                        <span className="text-lg">{chf(rappen(l.unitPrice * l.qty))}</span>
                      )}
                    </span>
                  </div>
                  {editing === l.variantId && !locked && (
                    <DiscountEditor
                      label={t('Rabatt auf {name}', { name: l.name })}
                      value={l.discount}
                      onApply={(discount) => {
                        dispatch({ type: 'discount', variantId: l.variantId, discount });
                        setEditing(null);
                      }}
                    />
                  )}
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
        {/* Only until the next sale starts: never the previous customer's receipt mid-sale. */}
        {lastReceipt && lines.length === 0 && !busy && !locked && (
          <button
            type="button"
            onClick={() => setShownReceipt(lastReceipt)}
            className="mt-2 min-h-12 rounded-2xl border border-line"
          >
            {t('Beleg {number} drucken oder senden', { number: lastReceipt })}
          </button>
        )}
        {shownReceipt && (
          <ReceiptView number={shownReceipt} onClose={() => setShownReceipt(null)} />
        )}

        <dl className="mt-auto space-y-2 text-lg">
          <div className="flex justify-between text-muted">
            <dt>{t('Artikel')}</dt>
            <dd className="tabular-nums">{lines.reduce((n, l) => n + l.qty, 0)}</dd>
          </div>
          {discounted && totals && (
            <div className="flex justify-between text-accent">
              <dt>{t('Rabatt')}</dt>
              <dd className="tabular-nums">−{chf(rappen(totals.discountRappen))}</dd>
            </div>
          )}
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

        {lines.length > 0 && !locked && (
          <div className="mt-4 space-y-2">
            {editing === 'receipt' ? (
              <DiscountEditor
                label={t('Rabatt auf Beleg')}
                value={receiptDiscount}
                onApply={(discount) => {
                  setReceiptDiscount(discount);
                  setEditing(null);
                }}
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditing('receipt')}
                className="min-h-11 w-full rounded-xl border border-line text-muted"
              >
                {receiptDiscount ? t('Rabatt auf Beleg ändern') : t('Rabatt auf Beleg')}
              </button>
            )}
            {totals === null && <p className="text-bad">{t('Rabatt höher als der Betrag')}</p>}
            {discounted && (
              <label className="block">
                <span className="text-sm text-muted">{t('Grund für den Rabatt')}</span>
                <input
                  list="discount-reasons"
                  value={reason}
                  maxLength={200}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 min-h-11 w-full rounded-xl border border-line px-3"
                />
                <datalist id="discount-reasons">
                  {DISCOUNT_REASONS.map((r) => (
                    <option key={r} value={t(r)} />
                  ))}
                </datalist>
              </label>
            )}
            {overLimit && (
              <p className="text-bad">
                {t('Über {limit} % Rabatt nur durch die Filialleitung', {
                  limit: discountLimit ?? 0,
                })}
              </p>
            )}
          </div>
        )}

        {payment && (
          <PaymentPanel
            state={payment}
            testMode={!!settings?.testMode}
            busy={busy}
            onCancel={stopPayment}
            onTestCard={testCard}
            onResend={resendToReader}
          />
        )}
        {sale && !payment && (
          <button
            type="button"
            disabled={busy || (!settings && sale.payment !== 'cash')}
            onClick={() => pay(sale.payment)}
            className="mt-6 min-h-16 rounded-2xl bg-bad text-lg font-medium text-cream disabled:opacity-30"
          >
            {busy ? t('Zahlung läuft …') : t('Zahlung erneut senden')}
          </button>
        )}
        {cashOpen && !locked && (
          <CashPanel
            dueRappen={roundTo5Rappen(total)}
            busy={busy}
            onCancel={() => setCashOpen(false)}
            onPay={(received) => {
              setCashOpen(false);
              pay('cash', received);
            }}
          />
        )}
        <div className={`mt-6 grid grid-cols-2 gap-3 ${locked || cashOpen ? 'hidden' : ''}`}>
          {PAYMENT_METHODS.filter((m) => !m.cashOnly || register.cashDrawer).map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={
                lines.length === 0 ||
                busy ||
                totals === null ||
                (discounted && !reason.trim()) ||
                (m.id !== 'cash' && !settings) ||
                (m.id === 'card' && viaStripe && !register.cardReader)
              }
              onClick={() => (m.id === 'cash' ? setCashOpen(true) : pay(m.id))}
              className="min-h-16 rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-30"
            >
              {t(m.label)}
            </button>
          ))}
        </div>
        {viaStripe && !register.cardReader && !locked && (
          <p className="mt-2 text-sm text-muted">
            {t('Kein Kartenleser verbunden – unter «Kassen» verbinden')}
          </p>
        )}
        <button
          type="button"
          disabled={lines.length === 0 || busy || locked}
          onClick={() => {
            dispatch({ type: 'clear' });
            resetDiscounts();
          }}
          className="mt-3 min-h-12 rounded-2xl border border-line text-muted disabled:opacity-30"
        >
          {t('Verkauf abbrechen')}
        </button>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={busy || locked}
            onClick={() => setDialog('receipts')}
            className="min-h-12 rounded-2xl border border-line disabled:opacity-30"
          >
            {t('Belege und Storno')}
          </button>
          <button
            type="button"
            disabled={busy || locked}
            onClick={() => setDialog('return')}
            className="min-h-12 rounded-2xl border border-line disabled:opacity-30"
          >
            {t('Retoure')}
          </button>
        </div>
        {refundPending && !dialog && (
          <button
            type="button"
            onClick={() => setDialog('return')}
            className="mt-3 min-h-12 w-full rounded-2xl bg-bad text-cream"
          >
            {t('Offene Rückerstattung abschliessen')}
          </button>
        )}
        {dialog && (
          <Refunds
            mode={dialog}
            registerId={register.id}
            sessionId={sessionId}
            cashDrawer={register.cashDrawer}
            onClose={closeDialog}
            onDone={(text, number) => {
              closeDialog();
              setNotice({ kind: 'ok', text });
              setLastReceipt(number);
            }}
            onShowReceipt={(number) => {
              closeDialog();
              setShownReceipt(number);
            }}
          />
        )}

        <div className="mt-6 border-t border-line pt-4">
          {closing ? (
            <ClosingPanel
              key={closing === 'loading' ? 'loading' : closing.expectedCashRappen}
              cash={closing === 'loading' ? null : closing}
              cashDrawer={register.cashDrawer}
              busy={busy}
              onCancel={() => setClosing(null)}
              onClose={(counted) => {
                // Checked again at the moment of closing: another tab may have one open.
                if (loadPendingRefund(register.id)) {
                  setRefundPending(true);
                  setClosing(null);
                  return;
                }
                const shown = closing === 'loading' ? null : closing;
                void run(async () => {
                  // Sales or refunds since the panel opened change what belongs in the drawer.
                  const fresh = await fetchSessionCash(sessionId);
                  if (shown && fresh.expectedCashRappen !== shown.expectedCashRappen) {
                    setClosing(fresh);
                    setNotice({
                      kind: 'error',
                      text: t('Der Sollbetrag hat sich geändert – bitte neu zählen'),
                    });
                    return;
                  }
                  try {
                    setReport(
                      await closeSession(
                        sessionId,
                        counted,
                        register.cashDrawer ? fresh.expectedCashRappen : undefined,
                      ),
                    );
                  } catch (e) {
                    // A sale between the check and the closing: show the new amount.
                    setClosing(await fetchSessionCash(sessionId).catch(() => fresh));
                    throw e;
                  }
                  setClosing(null);
                  setNotice(null);
                  setSessionId(null);
                  setLastReceipt(null);
                });
              }}
            />
          ) : (
            <button
              type="button"
              disabled={lines.length > 0 || busy || locked || refundPending}
              onClick={() => {
                setClosing('loading');
                void run(async () => {
                  try {
                    setClosing(await fetchSessionCash(sessionId));
                  } catch (e) {
                    setClosing(null);
                    throw e;
                  }
                });
              }}
              className="min-h-12 w-full rounded-2xl border border-line text-muted disabled:opacity-30"
            >
              {t('Kasse schliessen')}
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
