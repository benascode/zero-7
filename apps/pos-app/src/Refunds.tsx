import { rappen, refundAmount, roundTo5Rappen } from '@zero7/shared';
import { useEffect, useRef, useState } from 'react';
import { ApiError, errorText } from './api/client';
import {
  createRefund,
  fetchRefundable,
  fetchSessionReceipts,
  findReceipts,
  type FoundReceipt,
  type PaymentMethod,
  type Refundable,
  type RefundRequest,
  type SessionReceipt,
} from './api/pos';
import { useI18n, type MessageKey } from './i18n';
import { claimPendingRefund, clearPendingRefund, loadPendingRefund } from './pending-refund';

const PAYMENT_LABELS: ReadonlyMap<PaymentMethod, MessageKey> = new Map([
  ['cash', 'Bar'],
  ['card', 'Karte'],
  ['twint', 'TWINT'],
]);

/** Suggestions; any other reason can be typed. */
const REASONS: readonly MessageKey[] = ['Falsch erfasst', 'Umtausch', 'Defekt', 'Passt nicht'];

/** A receipt number (2026-000123) and what the search accepts while it is typed. */
const RECEIPT_NUMBER = /^\d{4}-\d{6}$/;
const RECEIPT_PREFIX = /^(?:\d{0,4}|\d{4}-\d{0,6})$/;

interface Props {
  mode: 'receipts' | 'return';
  registerId: string;
  sessionId: string;
  cashDrawer: boolean;
  onClose: () => void;
  /** The counter-receipt is done: notice text and its number (for printing). */
  onDone: (text: string, number: string) => void;
  onShowReceipt: (number: string) => void;
}

type Send = (request: RefundRequest, retry?: boolean) => Promise<void>;

/**
 * Storno of receipts of the open session, and returns by receipt number. A refund whose
 * outcome is unknown is kept on the device (pending-refund.ts) and blocks new ones until
 * it is sent again unchanged.
 */
export function Refunds({
  mode,
  registerId,
  sessionId,
  cashDrawer,
  onClose,
  onDone,
  onShowReceipt,
}: Props) {
  const { t, tr, chf } = useI18n();
  // Also one of an earlier session: the pos service confirms it on the stored session.
  const [pending, setPending] = useState<RefundRequest | null>(() => loadPendingRefund(registerId));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** Sends a refund; only a rejection of the refund itself forgets it. */
  const send: Send = async (request, retry = false) => {
    setBusy(true);
    setError(null);
    try {
      let claimed: boolean;
      try {
        claimed = await claimPendingRefund(registerId, request, retry);
      } catch {
        setError(t('Rückerstattung konnte nicht gespeichert werden'));
        return;
      }
      if (!claimed) {
        // Another tab holds an unresolved refund, or has settled this one meanwhile.
        const other = loadPendingRefund(registerId);
        setPending(other);
        setError(
          other
            ? t('Eine andere Rückerstattung ist noch offen – zuerst abschliessen')
            : t('Rückerstattung wurde in einem anderen Tab abgeschlossen'),
        );
        return;
      }
      setPending(request);
      const done = await createRefund(request);
      clearPendingRefund(request.id);
      setPending(null);
      const params = {
        number: done.number,
        amount: chf(rappen(-done.payableRappen)),
        payment: t(PAYMENT_LABELS.get(done.payment ?? 'cash') ?? 'Bar'),
      };
      // Booked, but Stripe refused the refund: the cashier pays out another way.
      if (done.refundStatus === 'failed') {
        clearPendingRefund(request.id);
        setPending(null);
        setError(
          t(
            'Beleg {number} gebucht, aber die Rückzahlung wurde abgelehnt – im Stripe-Dashboard prüfen',
            {
              number: done.number,
            },
          ),
        );
        return;
      }
      // Stripe takes the refund but finishes it later (e.g. TWINT): say so.
      if (done.refundStatus === 'pending') {
        clearPendingRefund(request.id);
        setPending(null);
        onDone(
          t('Beleg {number} gebucht – die Rückzahlung läuft bei Stripe', { number: done.number }),
          done.number,
        );
        return;
      }
      onDone(
        request.kind === 'storno'
          ? t('Storno {number}: {amount} zurück ({payment})', params)
          : t('Retoure {number}: {amount} zurück ({payment})', params),
        done.number,
      );
    } catch (e) {
      // Only a business answer of the pos service settles it; anything else may be a proxy.
      if (e instanceof ApiError && e.kind === 'input' && e.known) {
        clearPendingRefund(request.id);
        setPending(null);
        setError(errorText(e, tr));
      } else {
        setError(
          t('{error} – Rückerstattung unklar, bitte erneut senden', { error: errorText(e, tr) }),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'receipts' ? t('Belege und Storno') : t('Retoure');
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-40 flex justify-center overflow-y-auto bg-ink/40 p-4"
    >
      <div className="w-full max-w-xl self-start rounded-2xl bg-cream p-5 shadow-lg">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="min-h-11 rounded-xl border border-line px-4 disabled:opacity-30"
          >
            {t('Schliessen')}
          </button>
        </div>
        {error && <p className="mb-3 rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
        {pending ? (
          <div className="space-y-3">
            <p>
              {t('Rückerstattung zu Beleg {number} ist noch offen.', {
                number: pending.originalNumber,
              })}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void send(pending, true)}
              className="min-h-14 w-full rounded-2xl bg-bad text-lg font-medium text-cream disabled:opacity-30"
            >
              {busy ? t('Rückerstattung läuft …') : t('Rückerstattung erneut senden')}
            </button>
          </div>
        ) : mode === 'receipts' ? (
          <SessionReceipts sessionId={sessionId} busy={busy} send={send} onShow={onShowReceipt} />
        ) : (
          <Return sessionId={sessionId} cashDrawer={cashDrawer} busy={busy} send={send} />
        )}
      </div>
    </div>
  );
}

function ReasonField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  return (
    <label className="block">
      <span className="text-sm text-muted">{t('Grund')}</span>
      <input
        list="refund-reasons"
        value={value}
        maxLength={200}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 min-h-12 w-full rounded-xl border border-line bg-white px-3"
      />
      <datalist id="refund-reasons">
        {REASONS.map((r) => (
          <option key={r} value={t(r)} />
        ))}
      </datalist>
    </label>
  );
}

function SessionReceipts({
  sessionId,
  busy,
  send,
  onShow,
}: {
  sessionId: string;
  busy: boolean;
  send: Send;
  onShow: (number: string) => void;
}) {
  const { t, tr, chf, tag } = useI18n();
  const [receipts, setReceipts] = useState<SessionReceipt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<SessionReceipt | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    fetchSessionReceipts(sessionId).then(setReceipts, (e: unknown) => setError(errorText(e, tr)));
  }, [sessionId, tr]);

  if (receipts === null) {
    return error ? (
      <p className="text-bad">{error}</p>
    ) : (
      <p className="text-muted">{t('Lädt …')}</p>
    );
  }
  if (receipts.length === 0) return <p className="text-muted">{t('Noch keine Belege.')}</p>;
  return (
    <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
      {receipts.map((r) => {
        const time = new Date(r.createdAt).toLocaleTimeString(tag, {
          hour: '2-digit',
          minute: '2-digit',
        });
        const state =
          r.kind === 'storno'
            ? t('Storno')
            : r.kind === 'return'
              ? t('Retoure')
              : r.stornoed
                ? t('storniert')
                : r.returned
                  ? t('Retoure erfasst')
                  : null;
        const cancellable = r.kind === 'sale' && !r.stornoed && !r.returned;
        return (
          <li key={r.id} className="space-y-2 p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block font-mono">{r.number}</span>
                <span className="block text-sm text-muted">
                  {time} · {t(PAYMENT_LABELS.get(r.payment) ?? 'Bar')}
                  {state && ` · ${state}`}
                </span>
              </span>
              <span className="tabular-nums">{chf(rappen(r.payableRappen))}</span>
              <button
                type="button"
                aria-label={t('Beleg {number} anzeigen', { number: r.number })}
                onClick={() => onShow(r.number)}
                className="min-h-11 rounded-xl border border-line px-3"
              >
                {t('Beleg')}
              </button>
              {cancellable && cancelling?.id !== r.id && (
                <button
                  type="button"
                  onClick={() => {
                    setCancelling(r);
                    setReason('');
                  }}
                  className="min-h-11 rounded-xl border border-bad px-3 text-bad"
                >
                  {t('Stornieren')}
                </button>
              )}
            </div>
            {cancelling?.id === r.id && (
              <form
                className="space-y-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send({
                    id: crypto.randomUUID(),
                    kind: 'storno',
                    sessionId,
                    originalNumber: r.number,
                    reason: reason.trim(),
                    expectedTotalRappen: r.totalRappen,
                    // A storno pays back exactly what the sale took in.
                    expectedPayableRappen: r.payableRappen,
                  });
                }}
              >
                <ReasonField value={reason} onChange={setReason} />
                <button
                  type="submit"
                  disabled={busy || !reason.trim()}
                  className="min-h-12 w-full rounded-xl bg-bad text-cream disabled:opacity-30"
                >
                  {t('Beleg {number} stornieren', { number: r.number })}
                </button>
              </form>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Amount for the chosen units, by the rules of the pos service (@zero7/shared). */
export function returnAmount(found: Refundable, chosen: ReadonlyMap<string, number>): number {
  return found.lines.reduce((sum, l) => {
    const quantity = chosen.get(l.variantId) ?? 0;
    if (quantity === 0) return sum;
    return (
      sum +
      refundAmount(
        {
          quantity: l.quantity,
          netRappen: l.netRappen,
          refundedQuantity: l.quantity - l.left,
          refundedRappen: l.refundedRappen,
        },
        quantity,
      )
    );
  }, 0);
}

/** Cash back: rounded on everything refunded so far, minus what earlier returns paid. */
export function cashBack(found: Refundable, amount: number): number {
  return roundTo5Rappen(rappen(found.refunded.totalRappen + amount)) - found.refunded.payableRappen;
}

function Return({
  sessionId,
  cashDrawer,
  busy,
  send,
}: {
  sessionId: string;
  cashDrawer: boolean;
  busy: boolean;
  send: Send;
}) {
  const { t, tr, chf, tag } = useI18n();
  const [number, setNumber] = useState('');
  const [found, setFound] = useState<Refundable | null>(null);
  // Sales matching the typed prefix (empty: the newest); null while loading.
  const [matches, setMatches] = useState<FoundReceipt[] | null>(null);
  const search = useRef(0);
  const [chosen, setChosen] = useState<Map<string, number>>(new Map());
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Only the newest lookup counts: an older answer must not replace the current receipt.
  const lookup = useRef(0);

  // The list follows the input (debounced); only the newest answer counts.
  const prefix = number.trim();
  const validPrefix = RECEIPT_PREFIX.test(prefix);
  useEffect(() => {
    const request = ++search.current;
    // Every change drops the old list: Enter must not open a match of an earlier input.
    setMatches(validPrefix ? null : []);
    if (!validPrefix) return;
    const timer = window.setTimeout(() => {
      findReceipts(prefix).then(
        (list) => request === search.current && setMatches(list),
        (e: unknown) => {
          if (request !== search.current) return;
          setMatches([]);
          setError(errorText(e, tr));
        },
      );
    }, 250);
    return () => window.clearTimeout(timer);
  }, [prefix, validPrefix]);

  async function open(receiptNumber: string) {
    const request = ++lookup.current;
    setError(null);
    setFound(null);
    setChosen(new Map());
    setReason('');
    try {
      const result = await fetchRefundable(receiptNumber);
      if (request === lookup.current) setFound(result);
    } catch (e) {
      if (request === lookup.current) setError(errorText(e, tr));
    }
  }

  function load(event: React.FormEvent) {
    event.preventDefault();
    // A complete number opens at once; else the only match.
    if (RECEIPT_NUMBER.test(prefix)) void open(prefix);
    else if (validPrefix && matches?.length === 1 && matches[0]?.number.startsWith(prefix)) {
      void open(matches[0].number);
    }
  }

  const amount = found ? returnAmount(found, chosen) : 0;
  const payout = found?.payment === 'cash' ? cashBack(found, amount) : amount;
  const units = [...chosen.values()].reduce((n, q) => n + q, 0);
  const cashBlocked = found?.payment === 'cash' && !cashDrawer;

  return (
    <div className="space-y-4">
      <form onSubmit={load} className="flex gap-2">
        <label htmlFor="return-number" className="sr-only">
          {t('Belegnummer')}
        </label>
        <input
          id="return-number"
          value={number}
          onChange={(e) => {
            // A different number: the loaded receipt no longer matches the input.
            lookup.current++;
            setNumber(e.target.value);
            setFound(null);
            setChosen(new Map());
            setReason('');
          }}
          placeholder={t('Belegnummer, z. B. 2026-000123')}
          autoComplete="off"
          className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-white px-3 font-mono"
        />
        <button type="submit" className="min-h-12 rounded-xl bg-ink px-4 text-cream">
          {t('Suchen')}
        </button>
      </form>
      {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
      {!found && !validPrefix && (
        <p className="text-sm text-muted">
          {t('Nur Ziffern und Bindestrich, z. B. 2026 oder 2026-0001')}
        </p>
      )}
      {!found && validPrefix && matches === null && <p className="text-muted">{t('Lädt …')}</p>}
      {!found && validPrefix && matches?.length === 0 && (
        <p className="text-muted">{t('Keine Belege gefunden')}</p>
      )}
      {!found && validPrefix && matches && matches.length > 0 && (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
          {matches.map((r) => (
            <li key={r.number}>
              <button
                type="button"
                onClick={() => void open(r.number)}
                className="flex w-full items-center gap-3 p-3 text-left active:bg-sand"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-mono">{r.number}</span>
                  <span className="block text-sm text-muted">
                    {new Date(r.createdAt).toLocaleString(tag, {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}{' '}
                    · {r.registerName} · {t(PAYMENT_LABELS.get(r.payment) ?? 'Bar')}
                  </span>
                </span>
                <span className="tabular-nums">{chf(rappen(r.payableRappen))}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {found && (
        <button
          type="button"
          onClick={() => {
            lookup.current++;
            setFound(null);
            setChosen(new Map());
            setReason('');
          }}
          className="text-sm underline"
        >
          {t('Anderen Beleg wählen')}
        </button>
      )}
      {found?.stornoed && <p className="text-bad">{t('Beleg ist bereits storniert')}</p>}
      {found && !found.stornoed && (
        <>
          <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
            {found.lines.map((l) => {
              const q = chosen.get(l.variantId) ?? 0;
              const set = (n: number) =>
                setChosen((c) => new Map(c).set(l.variantId, Math.max(0, Math.min(l.left, n))));
              return (
                <li key={l.variantId} className="flex items-center gap-3 p-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{l.name}</span>
                    <span className="block text-sm text-muted">
                      {t('{left} von {quantity} rückgabefähig', {
                        left: l.left,
                        quantity: l.quantity,
                      })}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={t('{name} eins weniger', { name: l.name })}
                    disabled={q === 0}
                    onClick={() => set(q - 1)}
                    className="size-11 rounded-full bg-sand text-xl disabled:opacity-30"
                  >
                    −
                  </button>
                  <span className="w-6 text-center tabular-nums">{q}</span>
                  <button
                    type="button"
                    aria-label={t('{name} eins mehr', { name: l.name })}
                    disabled={q >= l.left}
                    onClick={() => set(q + 1)}
                    className="size-11 rounded-full bg-sand text-xl disabled:opacity-30"
                  >
                    +
                  </button>
                </li>
              );
            })}
          </ul>
          <ReasonField value={reason} onChange={setReason} />
          <p className="text-lg">
            {t('Zurück: {amount} ({payment})', {
              amount: chf(rappen(payout)),
              payment: t(PAYMENT_LABELS.get(found.payment) ?? 'Bar'),
            })}
          </p>
          {cashBlocked && (
            <p className="text-bad">{t('Bargeld zurück nur an der zentralen Kasse')}</p>
          )}
          <button
            type="button"
            onClick={() =>
              void send({
                id: crypto.randomUUID(),
                kind: 'return',
                sessionId,
                originalNumber: found.number,
                lines: [...chosen]
                  .filter(([, q]) => q > 0)
                  .map(([variantId, quantity]) => ({ variantId, quantity })),
                reason: reason.trim(),
                expectedTotalRappen: amount,
                expectedPayableRappen: payout,
              })
            }
            disabled={busy || units === 0 || !reason.trim() || cashBlocked}
            className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream disabled:opacity-30"
          >
            {t('Rückerstatten')}
          </button>
        </>
      )}
    </div>
  );
}
