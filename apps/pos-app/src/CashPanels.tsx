import { parseChf, rappen } from '@zero7/shared';
import { useState } from 'react';
import type { SessionCash } from './api/pos';
import { useI18n } from './i18n';

/** Francs typed at the till ("50" or "50.20"); null when empty or not an amount. */
export function parseAmount(input: string): number | null {
  if (!input.trim()) return null;
  try {
    return parseChf(input);
  } catch {
    return null;
  }
}

/** More than this above the amount due is a typing or scanning slip (a barcode with Enter). */
export const MAX_OVERPAY_RAPPEN = 100_000;

/** Notes that pay at least the amount due: quick buttons for the cash handed over. */
export function quickAmounts(dueRappen: number): number[] {
  return [5_000, 10_000, 20_000].filter((n) => n >= dueRappen);
}

/**
 * Cash payment: the amount handed over (empty: exact) and the change. The sale is booked
 * only with enough cash.
 */
export function CashPanel({
  dueRappen,
  busy,
  onCancel,
  onPay,
}: {
  dueRappen: number;
  busy: boolean;
  onCancel: () => void;
  /** The amount handed over (the amount due when paid exactly). */
  onPay: (receivedRappen: number) => void;
}) {
  const { t, chf } = useI18n();
  const [given, setGiven] = useState('');
  const received = given.trim() ? parseAmount(given) : dueRappen;
  const tooMuch = received !== null && received - dueRappen > MAX_OVERPAY_RAPPEN;
  const enough = received !== null && received >= dueRappen && !tooMuch;
  const pay = (amount: number) => onPay(amount);
  return (
    <section
      aria-label={t('Barzahlung')}
      className="mt-6 flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
    >
      <p className="text-lg font-medium">
        {t('Zu bezahlen (gerundet): {amount}', { amount: chf(rappen(dueRappen)) })}
      </p>
      <label htmlFor="received" className="text-sm text-muted">
        {t('Erhalten CHF')}
      </label>
      <input
        id="received"
        inputMode="decimal"
        autoComplete="off"
        autoFocus
        value={given}
        placeholder={t('leer: passend')}
        onChange={(e) => setGiven(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && enough && !busy) pay(received);
        }}
        className="min-h-12 rounded-xl border border-line px-4 text-lg tabular-nums"
      />
      <div className="grid grid-cols-4 gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => pay(dueRappen)}
          className="min-h-11 rounded-xl border border-line text-sm disabled:opacity-50"
        >
          {t('Passend')}
        </button>
        {quickAmounts(dueRappen).map((n) => (
          <button
            key={n}
            type="button"
            disabled={busy}
            onClick={() => pay(n)}
            className="min-h-11 rounded-xl border border-line text-sm tabular-nums disabled:opacity-50"
          >
            {n / 100}
          </button>
        ))}
      </div>
      {received === null ? (
        <p className="text-bad">{t('Ungültiger Betrag, z. B. 200 oder 200.50')}</p>
      ) : tooMuch ? (
        <p className="text-bad">{t('Betrag zu hoch – bitte prüfen')}</p>
      ) : enough ? (
        <p className="text-2xl font-semibold tabular-nums">
          {t('Rückgeld {amount}', { amount: chf(rappen(received - dueRappen)) })}
        </p>
      ) : (
        <p className="text-bad">
          {t('Es fehlen {amount}', { amount: chf(rappen(dueRappen - received)) })}
        </p>
      )}
      <button
        type="button"
        disabled={busy || !enough}
        onClick={() => received !== null && pay(received)}
        className="min-h-14 rounded-2xl bg-ink text-lg font-medium text-cream disabled:opacity-30"
      >
        {t('Bar bezahlen')}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="min-h-11 rounded-2xl border border-line text-muted disabled:opacity-50"
      >
        {t('Zurück')}
      </button>
    </section>
  );
}

/**
 * Closing of a session as its own step: the expected cash, the counted amount (required at
 * the central register) and a confirmation when they differ.
 */
export function ClosingPanel({
  cash,
  cashDrawer,
  busy,
  onCancel,
  onClose,
}: {
  /** null while loading. */
  cash: SessionCash | null;
  cashDrawer: boolean;
  busy: boolean;
  onCancel: () => void;
  onClose: (countedRappen?: number) => void;
}) {
  const { t, chf } = useI18n();
  const [counted, setCounted] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const amount = parseAmount(counted);
  const difference = cash && amount !== null ? amount - cash.expectedCashRappen : null;
  const ready = !cashDrawer || (amount !== null && (difference === 0 || confirmed));
  return (
    <section
      aria-label={t('Kassenabschluss')}
      className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
    >
      <h2 className="text-lg font-semibold">{t('Kassenabschluss')}</h2>
      {cash === null ? (
        <p className="text-muted">{t('Lädt …')}</p>
      ) : cashDrawer ? (
        <>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt>{t('Wechselgeld beim Öffnen')}</dt>
              <dd className="tabular-nums">{chf(rappen(cash.openingFloatRappen))}</dd>
            </div>
            <div className="flex justify-between">
              <dt>{t('Bar eingenommen (netto)')}</dt>
              <dd className="tabular-nums">{chf(rappen(cash.cashRappen))}</dd>
            </div>
            <div className="flex justify-between text-base font-semibold">
              <dt>{t('Soll in der Schublade')}</dt>
              <dd className="tabular-nums">{chf(rappen(cash.expectedCashRappen))}</dd>
            </div>
          </dl>
          <label htmlFor="counted" className="text-sm text-muted">
            {t('Gezähltes Bargeld (CHF)')}
          </label>
          <input
            id="counted"
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            value={counted}
            onChange={(e) => {
              setCounted(e.target.value);
              setConfirmed(false);
            }}
            className="min-h-12 rounded-xl border border-line px-4 text-lg tabular-nums"
          />
          {counted.trim() && amount === null && (
            <p className="text-bad">{t('Ungültiger Betrag, z. B. 200 oder 200.50')}</p>
          )}
          {difference !== null && (
            <p className={difference === 0 ? 'text-good' : 'text-bad'}>
              {t('Differenz {amount}', { amount: chf(rappen(difference)) })}
            </p>
          )}
          {difference !== null && difference !== 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="size-5"
              />
              {t('Nachgezählt – Differenz so buchen')}
            </label>
          )}
        </>
      ) : (
        <p className="text-muted">{t('Diese Kasse hat keine Bargeldschublade.')}</p>
      )}
      <button
        type="button"
        disabled={busy || cash === null || !ready}
        onClick={() => onClose(cashDrawer && amount !== null ? amount : undefined)}
        className="min-h-12 rounded-2xl bg-ink font-medium text-cream disabled:opacity-30"
      >
        {t('Kasse jetzt schliessen')}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="min-h-11 rounded-2xl border border-line text-muted disabled:opacity-50"
      >
        {t('Zurück')}
      </button>
    </section>
  );
}
