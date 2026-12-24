import { rappen } from '@zero7/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './api/client';
import { bookkeepingCsvUrl, fetchBookkeeping, type Bookkeeping } from './api/pos';
import { useI18n } from './i18n';

const ZONE = 'Europe/Zurich';

/** Today in Switzerland as YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date());

/** The first day of the month of a day (YYYY-MM-DD). */
const monthStart = (day: string) => `${day.slice(0, 8)}01`;

/** Days from one day to another, both included. */
const daysBetween = (from: string, to: string) =>
  (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;

/** The longest period of one file, as the pos service allows it. */
const MAX_PERIOD_DAYS = 366;

/**
 * Store management: the closings of a day and the entries of a period as product-neutral CSV
 * for the bookkeeping software (format: docs/operations/bookkeeping-export.md).
 */
export function Buchhaltung({ active }: { active: boolean }) {
  const [date, setDate] = useState(today);
  // Results belong to the day they were asked for: another day shows nothing stale.
  const [books, setBooks] = useState<{ date: string; data: Bookkeeping } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState(() => monthStart(today()));
  const [to, setTo] = useState(today);
  const { t, tr, chf, tag } = useI18n();
  const translate = useRef(tr);
  useEffect(() => {
    translate.current = tr;
  }, [tr]);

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

  const periodDays = daysBetween(from, to);
  const periodValid = periodDays >= 1 && periodDays <= MAX_PERIOD_DAYS;
  // Closings of the period that wait for Stripe are not in its file yet: checked before the
  // download is offered, so an incomplete file never goes out without the warning.
  const [check, setCheck] = useState<{ key: string; waiting: number | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const periodKey = `${from}_${to}`;
  useEffect(() => {
    if (!active || !periodValid) return;
    let current = true;
    fetchBookkeeping(from, to)
      .then((data) => {
        if (current) {
          setCheck({ key: periodKey, waiting: data.entries.filter((e) => e.waiting).length });
        }
      })
      .catch(() => {
        if (current) setCheck({ key: periodKey, waiting: null });
      });
    return () => {
      current = false;
    };
  }, [active, from, to, periodKey, periodValid, retry]);
  const checked = check?.key === periodKey ? check : null;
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
          </li>
        ))}
      </ul>
      {current && current.entries.length > 0 && (
        <a
          href={bookkeepingCsvUrl(date, date)}
          download
          className="min-h-12 self-start rounded-xl bg-ink px-4 py-3 font-medium text-cream"
        >
          {t('Buchungen als CSV herunterladen')}
        </a>
      )}
      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium">{t('Zeitraum')}</legend>
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">
            {t('Von')}
            <input
              type="date"
              value={from}
              max={to}
              onChange={(e) => e.target.value && setFrom(e.target.value)}
              className="min-h-12 rounded-xl border border-line px-4"
            />
          </label>
          <label className="flex flex-col gap-1">
            {t('Bis')}
            <input
              type="date"
              value={to}
              min={from}
              max={today()}
              onChange={(e) => e.target.value && setTo(e.target.value)}
              className="min-h-12 rounded-xl border border-line px-4"
            />
          </label>
        </div>
        {!periodValid && <p className="text-bad">{t('Höchstens ein Jahr pro Datei.')}</p>}
        {periodValid && checked?.waiting === null && (
          <p className="flex flex-wrap items-center gap-3 text-bad">
            {t('Der Zeitraum konnte nicht geprüft werden.')}
            <button
              type="button"
              onClick={() => setRetry((n) => n + 1)}
              className="min-h-11 rounded-xl border border-line px-3 text-sm"
            >
              {t('Nochmals prüfen')}
            </button>
          </p>
        )}
        {periodValid && !!checked?.waiting && (
          <p className="text-bad">
            {t(
              '{count} Abschlüsse warten noch auf die Antwort von Stripe und fehlen in der Datei.',
              {
                count: checked.waiting,
              },
            )}
          </p>
        )}
        {periodValid && checked && checked.waiting !== null && (
          <a
            href={bookkeepingCsvUrl(from, to)}
            download
            className="min-h-12 self-start rounded-xl border border-line px-4 py-3 font-medium"
          >
            {t('Zeitraum als CSV herunterladen')}
          </a>
        )}
      </fieldset>
    </section>
  );
}
