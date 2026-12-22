import { rappen } from '@zero7/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './api/client';
import { bookkeepingCsvUrl, fetchBookkeeping, sendToBexio, type Bookkeeping } from './api/pos';
import { useI18n, type MessageKey } from './i18n';

type Entry = Bookkeeping['entries'][number];

const STATUS: Record<NonNullable<Entry['bexio']>['status'], MessageKey> = {
  pending: 'bexio: wartet',
  sending: 'bexio: wird gesendet',
  booked: 'bexio: gebucht',
  failed: 'bexio: abgelehnt',
};

const ZONE = 'Europe/Zurich';

/** Today in Switzerland as YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());

/** Store management: the closings of a day for the books (CSV, bexio). */
export function Buchhaltung({ active }: { active: boolean }) {
  const [date, setDate] = useState(today);
  // Results belong to the day they were asked for: another day shows nothing stale.
  const [books, setBooks] = useState<{ date: string; data: Bookkeeping } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Errors of sending to bexio survive the refresh that follows.
  const [sendError, setSendError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, tr, chf, tag } = useI18n();
  const translate = useRef(tr);
  useEffect(() => {
    translate.current = tr;
  }, [tr]);
  const shownDate = useRef(date);
  useEffect(() => {
    shownDate.current = date;
  }, [date]);

  const latest = useRef(0);
  const load = useCallback(async (day: string) => {
    const request = ++latest.current;
    try {
      const data = await fetchBookkeeping(day);
      if (request === latest.current) {
        setBooks({ date: day, data });
        setError(null);
      }
    } catch (err) {
      if (request === latest.current) {
        setBooks(null);
        setError(errorText(err, translate.current));
      }
    }
  }, []);
  useEffect(() => {
    if (active) void load(date);
  }, [active, date, load]);

  const resend = async (entry: Entry) => {
    setBusy(true);
    setSendError(null);
    try {
      await sendToBexio(entry.kind, entry.id);
    } catch (err) {
      setSendError(errorText(err, translate.current));
    } finally {
      setBusy(false);
      // The day shown now, also if another one was picked meanwhile.
      await load(shownDate.current);
    }
  };

  const current = books?.date === date ? books.data : null;
  return (
    <section
      aria-labelledby="books-title"
      className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
    >
      <h2 id="books-title" className="font-semibold">
        {t('Buchhaltung')}
      </h2>
      <label htmlFor="books-date">{t('Tagesabschluss vom')}</label>
      <input
        id="books-date"
        type="date"
        value={date}
        max={today()}
        onChange={(e) => e.target.value && setDate(e.target.value)}
        className="min-h-12 rounded-xl border border-line px-4"
      />
      {current && current.entries.length === 0 && (
        <p className="text-muted">{t('An diesem Tag wurde keine Kasse geschlossen.')}</p>
      )}
      <ul className="flex flex-col gap-2">
        {current?.entries.map((e) => (
          <li key={`${e.kind}-${e.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">
              {e.kind === 'session'
                ? e.label
                : t('Korrektur: Rückzahlung {number} abgelehnt', { number: e.label })}
            </span>
            <span className="text-sm text-muted">
              {new Date(e.at).toLocaleTimeString(tag, {
                hour: '2-digit',
                minute: '2-digit',
                timeZone: ZONE,
              })}
            </span>
            <span className="tabular-nums">{chf(rappen(e.amountRappen))}</span>
            {e.waiting && (
              <span className="text-muted">{t('wartet auf die Antwort von Stripe')}</span>
            )}
            {e.bexio && (
              <span className={e.bexio.status === 'failed' ? 'text-bad' : 'text-muted'}>
                {t(STATUS[e.bexio.status])}
                {e.bexio.error && ` (${e.bexio.error})`}
              </span>
            )}
            {current.bexio && (!e.bexio || e.bexio.status === 'failed') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void resend(e)}
                className="min-h-11 rounded-xl border border-line px-3 text-sm disabled:opacity-50"
              >
                {t('An bexio senden')}
              </button>
            )}
          </li>
        ))}
      </ul>
      {current && current.entries.length > 0 && (
        <a
          href={bookkeepingCsvUrl(date)}
          download
          className="min-h-12 self-start rounded-xl bg-ink px-4 py-3 font-medium text-cream"
        >
          {t('Buchungen als CSV herunterladen')}
        </a>
      )}
      {(error ?? sendError) && (
        <p role="alert" className="text-bad">
          {error ?? sendError}
        </p>
      )}
    </section>
  );
}
