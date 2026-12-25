import { rappen } from '@zero7/shared';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { errorText } from './api/client';
import {
  emailReceipt,
  fetchReceiptDocument,
  type PaymentMethod,
  type ReceiptDocument,
} from './api/pos';
import { useI18n, type MessageKey } from './i18n';

const PAYMENT_LABELS: ReadonlyMap<PaymentMethod, MessageKey> = new Map([
  ['cash', 'Bar'],
  ['card', 'Karte'],
  ['twint', 'TWINT'],
]);

/** "8.1 %" from basis points. */
const percent = (bp: number) => `${(bp / 100).toString()} %`;

type Card = NonNullable<ReceiptDocument['card']>;

/** Card receipts (Stripe Terminal): brand and last digits, then EMV application and AID. */
export const cardLine = (c: Card) =>
  `${c.brand.toUpperCase()} **** ${c.last4}${c.accountType ? ` (${c.accountType})` : ''}`;
export const emvLine = (c: Card) =>
  [c.application, c.aid && `AID ${c.aid}`].filter(Boolean).join(' · ');

/** The receipt as on 80 mm paper: what the preview shows is what the printer gets. */
export function ReceiptPaper({ receipt: r }: { receipt: ReceiptDocument }) {
  const { t, chf, tag } = useI18n();
  const money = (amount: number) => chf(rappen(amount));
  const title = r.kind === 'storno' ? t('Storno') : r.kind === 'return' ? t('Retoure') : t('Beleg');
  const row = 'flex justify-between gap-2';
  return (
    <div className="receipt-paper mx-auto w-[72mm] bg-white p-3 font-mono text-[11px] leading-snug text-ink shadow">
      <div className="text-center">
        <p className="text-sm font-bold">{r.store.name}</p>
        {r.store.address && <p>{r.store.address}</p>}
        {r.store.phone && <p>{r.store.phone}</p>}
        {r.store.email && <p>{r.store.email}</p>}
        {r.store.uid && <p>UID {r.store.uid}</p>}
      </div>
      <hr className="my-2 border-dashed border-ink" />
      <p className="font-bold">
        {title} {r.number}
      </p>
      <p>
        {new Date(r.createdAt).toLocaleString(tag, {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Europe/Zurich',
        })}
        {r.register && ` · ${r.register}`}
      </p>
      {r.originalNumber && <p>{t('Zu Beleg {number}', { number: r.originalNumber })}</p>}
      <hr className="my-2 border-dashed border-ink" />
      <ul>
        {r.lines.map((l, i) => (
          <li key={i}>
            <p className="break-words">{l.name}</p>
            <p className={row}>
              <span>
                {l.quantity} × {money(l.unitPriceRappen)}
              </span>
              <span>
                {money(l.grossRappen)}
                {l.vatCode && ` ${l.vatCode}`}
              </span>
            </p>
            {l.discountRappen !== 0 && (
              <p className={row}>
                <span>{t('Rabatt')}</span>
                <span>{money(-l.discountRappen)}</span>
              </p>
            )}
          </li>
        ))}
      </ul>
      <hr className="my-2 border-dashed border-ink" />
      <p className={`${row} text-sm font-bold`}>
        <span>{t('Total')}</span>
        <span>{money(r.totalRappen)}</span>
      </p>
      {r.roundingRappen !== 0 && (
        <p className={row}>
          <span>{t('Rundung')}</span>
          <span>{money(r.roundingRappen)}</span>
        </p>
      )}
      <p className={`${row} font-bold`}>
        <span>
          {r.kind === 'sale'
            ? t('Bezahlt')
            : r.refund === 'pending'
              ? t('Rückzahlung bei Stripe ausstehend')
              : r.refund === 'failed'
                ? t('Rückzahlung abgelehnt')
                : t('Zurückbezahlt')}{' '}
          ({t(PAYMENT_LABELS.get(r.payment) ?? 'Bar')})
        </span>
        <span>{money(Math.abs(r.payableRappen))}</span>
      </p>
      {r.tenderedRappen !== undefined && (
        <>
          <p className={row}>
            <span>{t('Bar erhalten')}</span>
            <span>{money(r.tenderedRappen)}</span>
          </p>
          <p className={row}>
            <span>{t('Rückgeld')}</span>
            <span>{money(r.changeRappen ?? 0)}</span>
          </p>
        </>
      )}
      {r.card && <p>{cardLine(r.card)}</p>}
      {r.card && (r.card.application || r.card.aid) && <p>{emvLine(r.card)}</p>}
      {r.vat.length > 0 && (
        <>
          <hr className="my-2 border-dashed border-ink" />
          <p>{t('Preise inkl. MWST')}</p>
        </>
      )}
      {r.vat.map((v) => (
        <p key={v.code} className={row}>
          <span>
            {v.code} {percent(v.rateBp)} {t('von')} {money(v.grossRappen)}
          </span>
          <span>{money(v.vatRappen)}</span>
        </p>
      ))}
      {r.kind === 'sale' && (
        <p className="mt-3 text-center">{t('Vielen Dank für Ihren Einkauf')}</p>
      )}
    </div>
  );
}

/**
 * Request ids of mails without an answer yet, per receipt, address and language: sending
 * again (also after closing and reopening the dialog) reuses the id, so the server sends
 * one mail. Cleared once the server accepted it.
 */
const UNANSWERED = new Map<string, string>();

function attemptFor(key: string): string {
  const known = UNANSWERED.get(key);
  if (known) return known;
  const id = crypto.randomUUID();
  UNANSWERED.set(key, id);
  return id;
}

/** Preview of a receipt with printing and sending by e-mail. */
export function ReceiptView({ number, onClose }: { number: string; onClose: () => void }) {
  const { t, tr, locale } = useI18n();
  const [receipt, setReceipt] = useState<ReceiptDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchReceiptDocument(number).then(setReceipt, (e: unknown) => setError(errorText(e, tr)));
  }, [number, tr]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('Beleg {number}', { number })}
      className="fixed inset-0 z-50 flex justify-center overflow-y-auto bg-ink/40 p-4"
    >
      <div className="w-full max-w-md space-y-4 self-start rounded-2xl bg-cream p-5 shadow-lg">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">{t('Beleg {number}', { number })}</h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl border border-line px-4"
          >
            {t('Schliessen')}
          </button>
        </div>
        {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
        {!receipt && !error && <p className="text-muted">{t('Lädt …')}</p>}
        {receipt && (
          <>
            <ReceiptPaper receipt={receipt} />
            {/* The printed copy: outside the dialog, in the page's normal flow (index.css). */}
            {createPortal(
              <div id="receipt-print">
                <ReceiptPaper receipt={receipt} />
              </div>,
              document.body,
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream"
            >
              {t('Drucken')}
            </button>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const to = email.trim();
                setBusy(true);
                setError(null);
                setSent(null);
                const key = `${number}|${to.toLowerCase()}|${locale}`;
                emailReceipt(number, attemptFor(key), to, locale)
                  .then(() => {
                    // Accepted for sending; the mail server delivers it shortly after.
                    UNANSWERED.delete(key);
                    setSent(t('Beleg wird an {email} gesendet', { email: to }));
                    setEmail('');
                  })
                  .catch((err: unknown) => setError(errorText(err, tr)))
                  .finally(() => setBusy(false));
              }}
            >
              <label htmlFor="receipt-email" className="sr-only">
                {t('E-Mail der Kundin oder des Kunden')}
              </label>
              <input
                id="receipt-email"
                type="email"
                inputMode="email"
                autoComplete="off"
                required
                maxLength={254}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('E-Mail der Kundin oder des Kunden')}
                className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-white px-3"
              />
              <button
                type="submit"
                disabled={busy || !email.trim()}
                className="min-h-12 rounded-xl bg-ink px-4 text-cream disabled:opacity-30"
              >
                {t('Senden')}
              </button>
            </form>
            {sent && (
              <p role="status" className="rounded-xl bg-good/10 px-4 py-3 text-good">
                {sent}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
