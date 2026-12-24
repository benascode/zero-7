import { encode } from 'uqr';
import type { PaymentState } from './api/pos';
import { useI18n } from './i18n';
import { rappen } from '@zero7/shared';

/** QR code as SVG squares (no HTML injection, works under the strict CSP). */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  const cells: string[] = [];
  data.forEach((row, y) =>
    row.forEach((on, x) => {
      if (on) cells.push(`M${x} ${y}h1v1h-1z`);
    }),
  );
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="mx-auto h-64 w-64 bg-white"
    >
      <path d={cells.join('')} fill="#000" />
    </svg>
  );
}

/**
 * A card or TWINT payment while it runs: the customer pays on the reader or scans the QR
 * code; the till polls the state. In test mode test cards stand in for real ones.
 */
export function PaymentPanel({
  state,
  testMode,
  busy,
  onCancel,
  onTestCard,
  onResend,
}: {
  state: PaymentState;
  testMode: boolean;
  busy: boolean;
  onCancel: () => void;
  onTestCard: (outcome: 'approve' | 'decline') => void;
  onResend: () => void;
}) {
  const { t, chf } = useI18n();
  const amount = chf(rappen(state.amountRappen));
  return (
    <section
      aria-live="polite"
      aria-label={t('Zahlung')}
      className="mt-6 flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
    >
      {state.method === 'card' ? (
        <p className="text-lg font-medium">
          {t('Karte am Kartenleser vorhalten oder einstecken: {amount}', { amount })}
        </p>
      ) : (
        <>
          <p className="text-lg font-medium">
            {t('Mit der Handy-Kamera scannen, dann in TWINT bezahlen: {amount}', { amount })}
          </p>
          {state.qrUrl ? (
            <QrCode text={state.qrUrl} label={t('TWINT-QR-Code')} />
          ) : (
            <p className="text-muted">{t('Lädt …')}</p>
          )}
        </>
      )}
      <p className="text-sm text-muted">{t('Warte auf die Zahlung …')}</p>
      {state.readerIdle && (
        <button
          type="button"
          disabled={busy}
          onClick={onResend}
          className="min-h-11 rounded-xl bg-ink text-cream disabled:opacity-50"
        >
          {t('Erneut an den Kartenleser senden')}
        </button>
      )}
      {testMode && state.method === 'card' && (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => onTestCard('approve')}
            className="min-h-11 rounded-xl border border-line text-sm disabled:opacity-50"
          >
            {t('Testkarte: bezahlt')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onTestCard('decline')}
            className="min-h-11 rounded-xl border border-line text-sm disabled:opacity-50"
          >
            {t('Testkarte: abgelehnt')}
          </button>
        </div>
      )}
      {testMode && state.method === 'twint' && state.qrUrl && (
        <a
          href={state.qrUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-center text-sm underline"
        >
          {t('Stripe-Testseite öffnen')}
        </a>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="min-h-12 rounded-2xl border border-line text-muted disabled:opacity-50"
      >
        {t('Zahlung abbrechen')}
      </button>
    </section>
  );
}
