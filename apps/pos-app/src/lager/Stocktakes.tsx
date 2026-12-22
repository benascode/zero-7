import { isValidGtin, rappen } from '@zero7/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, errorText } from '../api/client';
import { findVariantByGtin, type User } from '../api/inventory';
import {
  cancelStocktake,
  closeStocktake,
  countStock,
  fetchAreaChoices,
  fetchAreaVariants,
  fetchStocktake,
  fetchVariantInfo,
  listStocktakes,
  openStocktake,
  type FacetChoice,
  type Location,
  type Stocktake,
  type StocktakeHead,
  type StocktakeLine,
  type VariantInfo,
} from '../api/stock';
import { download } from '../pdf/pdf';
import {
  locationLabel,
  showsValues,
  stocktakeCsv,
  stocktakePdf,
  totals,
  listRows,
} from '../pdf/stocktake-list';
import { useI18n, type MessageKey } from '../i18n';
import { useScanner } from '../use-scanner';
import { MissedScans } from './MissedScans';

interface Props {
  active: boolean;
  user: User;
  onSessionLost: () => void;
}

function statusLabel(status: StocktakeHead['status']): MessageKey {
  return status === 'open' ? 'offen' : status === 'closed' ? 'abgeschlossen' : 'abgebrochen';
}

/** Translations plus amounts, dates and locations in the chosen language. */
function useFormat() {
  const i18n = useI18n();
  const { t, tag } = i18n;
  return {
    ...i18n,
    money: (r: number) => i18n.chf(rappen(r)),
    date: (iso: string) =>
      new Date(iso).toLocaleString(tag, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    place: (l: Location) => t(locationLabel(l)),
    // "im Laden" / "im Lager": the preposition differs per language.
    inPlace: (l: Location) => (l === 'shop' ? t('im Laden') : t('im Lager')),
  };
}

/** Stocktakes (spec 5.6): open, count with several devices, check differences, close, list. */
export function Stocktakes({ active, user, onSessionLost }: Props) {
  const has = (p: string) =>
    user.permissions.includes(p) || user.permissions.includes('SuperAdmin');
  const canManage = has('ManageStocktake');
  const [heads, setHeads] = useState<StocktakeHead[] | null>(null);
  const [current, setCurrent] = useState<Stocktake | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t, tr, date } = useFormat();

  function fail(failure: unknown) {
    setError(errorText(failure, tr));
    if (failure instanceof ApiError && failure.kind === 'forbidden') onSessionLost();
  }

  async function reload() {
    try {
      setHeads(await listStocktakes());
    } catch (failure) {
      fail(failure);
    }
  }

  useEffect(() => {
    if (active && heads === null) void reload();
  }, [active]);

  async function show(id: string) {
    setError(null);
    try {
      setCurrent(await fetchStocktake(id));
    } catch (failure) {
      fail(failure);
    }
  }

  if (current) {
    return (
      <StocktakeDetail
        active={active}
        stocktake={current}
        canManage={canManage}
        // A late answer for a stocktake the operator has left must not reopen it.
        onChange={(next) => setCurrent((c) => (c?.id === next.id ? next : c))}
        onBack={() => {
          setCurrent(null);
          void reload();
        }}
        onFail={fail}
      />
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-4 p-4">
      {error && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{error}</p>}
      {creating ? (
        <NewStocktake
          onCancel={() => setCreating(false)}
          onOpened={(s) => {
            setCreating(false);
            setCurrent(s);
          }}
          onFail={fail}
        />
      ) : (
        canManage && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80"
          >
            {t('Neue Inventur')}
          </button>
        )
      )}
      {heads === null ? (
        <p className="px-1 text-muted">{t('Lade Inventuren …')}</p>
      ) : heads.length === 0 ? (
        <p className="px-1 text-muted">{t('Noch keine Inventur.')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
          {heads.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                onClick={() => void show(h.id)}
                className="flex w-full items-center justify-between gap-3 p-4 text-left active:bg-sand"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{h.reference}</span>
                  <span className="block text-sm text-muted">
                    {h.kind === 'full' ? t('Vollinventur') : t('Teilinventur')} · {date(h.openedAt)}
                  </span>
                </span>
                <span
                  className={`shrink-0 rounded-full px-3 py-1 text-sm ${h.status === 'open' ? 'bg-good/10 text-good' : 'bg-sand text-muted'}`}
                >
                  {t(statusLabel(h.status))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewStocktake({
  onCancel,
  onOpened,
  onFail,
}: {
  onCancel: () => void;
  onOpened: (s: Stocktake) => void;
  onFail: (failure: unknown) => void;
}) {
  const { t, tag, place } = useFormat();
  const [kind, setKind] = useState<'full' | 'partial'>('partial');
  const [reference, setReference] = useState(
    t('Inventur {date}', { date: new Date().toLocaleDateString(tag) }),
  );
  const [location, setLocation] = useState<Location | ''>('');
  const [area, setArea] = useState('');
  const [choices, setChoices] = useState<FacetChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    fetchAreaChoices().then(setChoices, onFail);
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    setBusy(true);
    try {
      if (kind === 'full') {
        onOpened(await openStocktake({ kind, reference }));
        return;
      }
      const variants = await fetchAreaVariants(area);
      if (variants.length === 0) {
        setMessage(t('In diesem Bereich gibt es keine Artikel.'));
        return;
      }
      onOpened(await openStocktake({ kind, reference, variants, location: location || undefined }));
    } catch (failure) {
      onFail(failure);
    } finally {
      setBusy(false);
    }
  }

  const field = 'min-h-12 w-full rounded-xl border border-line bg-white px-3';
  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="space-y-3 rounded-2xl border border-line bg-white p-4"
    >
      <h2 className="text-lg font-semibold">{t('Neue Inventur')}</h2>
      <fieldset className="flex gap-2">
        <legend className="sr-only">{t('Art')}</legend>
        {(['partial', 'full'] as const).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={`min-h-12 flex-1 rounded-xl border border-line ${kind === k ? 'bg-ink text-cream' : ''}`}
          >
            {k === 'partial' ? t('Teilinventur') : t('Vollinventur')}
          </button>
        ))}
      </fieldset>
      <label className="block">
        <span className="text-sm text-muted">{t('Bezeichnung')}</span>
        <input
          required
          maxLength={100}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          className={field}
        />
      </label>
      {kind === 'partial' ? (
        <>
          <label className="block">
            <span className="text-sm text-muted">{t('Bereich (Kategorie oder Marke)')}</span>
            <select
              required
              value={area}
              onChange={(e) => setArea(e.target.value)}
              className={field}
            >
              <option value="">{t('Bitte wählen')}</option>
              {(['category', 'brand'] as const).map((facet) => (
                <optgroup key={facet} label={facet === 'category' ? t('Kategorie') : t('Marke')}>
                  {choices
                    .filter((c) => c.facet === facet)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-sm text-muted">{t('Lagerort')}</span>
            <select
              value={location}
              onChange={(e) => setLocation(e.target.value as Location | '')}
              className={field}
            >
              <option value="">{t('Laden und Lager')}</option>
              <option value="shop">{place('shop')}</option>
              <option value="storeroom">{place('storeroom')}</option>
            </select>
          </label>
          <p className="text-sm text-muted">
            {t(
              'Gezählt wird während der Öffnungszeit; Verkäufe während der Zählung werden beim Abschluss verrechnet.',
            )}
          </p>
        </>
      ) : (
        <p className="text-sm text-muted">
          {t(
            'Alle Artikel in Laden und Lager. Andere Lagerbuchungen sind bis zum Abschluss gesperrt.',
          )}
        </p>
      )}
      {message && <p className="text-bad">{message}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-12 flex-1 rounded-xl border border-line active:bg-sand"
        >
          {t('Abbrechen')}
        </button>
        <button
          type="submit"
          disabled={busy}
          className="min-h-12 flex-1 rounded-xl bg-ink text-cream disabled:opacity-50"
        >
          {t('Eröffnen')}
        </button>
      </div>
    </form>
  );
}

function StocktakeDetail({
  active,
  stocktake,
  canManage,
  onChange,
  onBack,
  onFail,
}: {
  active: boolean;
  stocktake: Stocktake;
  canManage: boolean;
  onChange: (s: Stocktake) => void;
  onBack: () => void;
  onFail: (failure: unknown) => void;
}) {
  // A full stocktake counts both locations, also before its first line exists.
  const counted = [...new Set(stocktake.lines.map((l) => l.location))].sort() as Location[];
  const locations: Location[] =
    stocktake.kind === 'full' || counted.length === 0 ? ['shop', 'storeroom'] : counted;
  const [location, setLocation] = useState<Location>(locations[0] ?? 'shop');
  const [last, setLast] = useState<{
    variantId: string;
    name: string;
    location: Location;
  } | null>(null);
  const [overwrite, setOverwrite] = useState('');
  const [code, setCode] = useState('');
  const [names, setNames] = useState<Map<string, VariantInfo>>(new Map());
  const [reviewing, setReviewing] = useState(false);
  const [uncounted, setUncounted] = useState<'zero' | 'keep'>('keep');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { t, tr, tag, date, place, inPlace } = useFormat();
  const latest = useRef(0);
  // Scans run one after the other; review and closing wait for the last one.
  const scans = useRef<Promise<void>>(Promise.resolve());
  // Errors show here: the list's error line is hidden while a stocktake is open.
  const fail = (failure: unknown) => {
    setMessage(errorText(failure, tr));
    onFail(failure);
  };
  const [pending, setPending] = useState(0);
  // Scans that were not counted: kept until seen, the review waits for them.
  const [missed, setMissed] = useState<string[]>([]);
  const miss = (item: string) => setMissed((m) => [...m, item]);
  const open = stocktake.status === 'open';

  async function apply(call: Promise<Stocktake>) {
    const seq = ++latest.current;
    const next = await call;
    if (seq === latest.current) onChange(next);
    return next;
  }

  async function scan(raw: string) {
    const gtin = raw.trim();
    if (!gtin || !open) return;
    setMessage(null);
    if (!isValidGtin(gtin)) {
      miss(t('{code}: ungültiger Code (Länge oder Prüfziffer)', { code: gtin }));
      return;
    }
    try {
      const variant = await findVariantByGtin(gtin);
      if (!variant) {
        miss(
          t('{code}: unbekannter Code, zuerst unter «Scannen» erfassen', {
            code: gtin,
          }),
        );
        return;
      }
      await apply(
        countStock(stocktake.id, { variantId: variant.id, sku: variant.sku, location, add: 1 }),
      );
      setLast({ variantId: variant.id, name: variant.name, location });
      setOverwrite('');
    } catch (failure) {
      miss(`${gtin}: ${errorText(failure, tr)}`);
      fail(failure);
    }
  }

  /** Every count (scanner, typed code, correction) one after the other; review waits. */
  function enqueue(work: () => Promise<void>) {
    setPending((n) => n + 1);
    scans.current = scans.current.then(work).finally(() => setPending((n) => n - 1));
  }

  useScanner((c) => enqueue(() => scan(c)), active && open && !reviewing);

  const lastLine = last
    ? stocktake.lines.find((l) => l.variantId === last.variantId && l.location === last.location)
    : undefined;

  async function setCounted(value: string) {
    // Empty is no count (Number('') would be 0); an entered 0 is.
    if (value.trim() === '') return;
    const n = Number(value);
    if (!last || !lastLine || !Number.isInteger(n) || n < 0) return;
    try {
      await apply(
        countStock(stocktake.id, {
          variantId: last.variantId,
          sku: lastLine.sku,
          location: last.location,
          counted: n,
        }),
      );
      setOverwrite('');
    } catch (failure) {
      fail(failure);
    }
  }

  /** Names for the difference list and the PDF (admin API), loaded once. */
  async function ensureNames(): Promise<Map<string, VariantInfo>> {
    const missing = stocktake.lines.map((l) => l.variantId).filter((id) => !names.has(id));
    if (missing.length === 0) return names;
    const loaded = await fetchVariantInfo(missing);
    const next = new Map([...names, ...loaded]);
    setNames(next);
    return next;
  }

  async function exportList(format: 'pdf' | 'csv') {
    try {
      const n = await ensureNames();
      const file = `inventur-${stocktake.reference.replace(/[^\w.-]+/g, '-')}`;
      if (format === 'pdf') {
        download(stocktakePdf(stocktake, n, tr, tag), `${file}.pdf`, 'application/pdf');
      } else download(stocktakeCsv(stocktake, n), `${file}.csv`, 'text/csv;charset=utf-8');
    } catch (failure) {
      fail(failure);
    }
  }

  async function review() {
    try {
      // Counts still on their way first, then the server's state (other devices count too).
      await scans.current;
      await apply(fetchStocktake(stocktake.id));
      await ensureNames();
      setReviewing(true);
    } catch (failure) {
      fail(failure);
    }
  }

  async function finish(kind: 'close' | 'cancel') {
    setBusy(true);
    try {
      await scans.current;
      const done = await apply(
        kind === 'close' ? closeStocktake(stocktake.id, uncounted) : cancelStocktake(stocktake.id),
      );
      setReviewing(false);
      if (done.status === 'closed') await ensureNames();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  const here = stocktake.lines.filter((l) => l.location === location);
  const countedHere = here.filter((l) => l.counted !== null).length;
  const nameOf = (l: StocktakeLine) => {
    const n = names.get(l.variantId);
    return n ? [n.name, n.detail].filter(Boolean).join(' · ') : l.sku;
  };

  return (
    <div className="mx-auto max-w-xl space-y-4 p-4">
      <button type="button" onClick={onBack} className="min-h-11 px-1 text-muted">
        ← {t('Alle Inventuren')}
      </button>
      <header>
        <h2 className="text-xl font-semibold">{stocktake.reference}</h2>
        <p className="text-muted">
          {stocktake.kind === 'full' ? t('Vollinventur') : t('Teilinventur')} ·{' '}
          {t(statusLabel(stocktake.status))}
          {stocktake.closedAt ? ` · ${date(stocktake.closedAt)}` : ''}
        </p>
      </header>
      {message && <p className="rounded-xl bg-bad/10 px-4 py-3 text-bad">{message}</p>}

      {open && !reviewing && (
        <>
          {locations.length > 1 && (
            <div className="flex gap-2" role="group" aria-label={t('Lagerort beim Zählen')}>
              {locations.map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={location === l}
                  onClick={() => setLocation(l)}
                  className={`min-h-12 flex-1 rounded-xl border border-line ${location === l ? 'bg-ink text-cream' : ''}`}
                >
                  {place(l)}
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const typed = code;
              enqueue(() => scan(typed));
              setCode('');
            }}
            className="flex gap-2"
          >
            <label htmlFor="count-code" className="sr-only">
              {t('Strichcode')}
            </label>
            <input
              id="count-code"
              inputMode="numeric"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t('Zählen {where}: scannen = +1', {
                where: inPlace(location),
              })}
              className="min-h-14 min-w-0 flex-1 rounded-xl border border-line bg-white px-4 text-lg"
            />
            <button type="submit" className="min-h-14 rounded-xl bg-ink px-5 text-cream">
              +1
            </button>
          </form>
          {last && lastLine && (
            <section className="rounded-2xl border border-line bg-white p-4">
              <p className="font-medium">{last.name}</p>
              <p className="text-3xl tabular-nums">
                {lastLine.counted ?? 0}{' '}
                <span className="text-base text-muted">
                  {t('gezählt {where}', { where: inPlace(last.location) })}
                </span>
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = overwrite;
                  enqueue(() => setCounted(value));
                }}
                className="mt-3 flex gap-2"
              >
                <label htmlFor="count-overwrite" className="sr-only">
                  {t('Menge überschreiben')}
                </label>
                <input
                  id="count-overwrite"
                  type="number"
                  required
                  min={0}
                  inputMode="numeric"
                  value={overwrite}
                  onChange={(e) => setOverwrite(e.target.value)}
                  placeholder={t('Menge korrigieren')}
                  className="min-h-12 min-w-0 flex-1 rounded-xl border border-line px-3"
                />
                <button type="submit" className="min-h-12 rounded-xl border border-line px-4">
                  {t('Setzen')}
                </button>
              </form>
            </section>
          )}
          <p className="px-1 text-muted">
            {t('{counted} von {total} Artikeln {where} gezählt.', {
              counted: countedHere,
              total: here.length,
              where: inPlace(location),
            })}
          </p>
          <MissedScans items={missed} onSeen={() => setMissed([])} />
          {canManage && (
            <button
              type="button"
              onClick={() => void review()}
              disabled={pending > 0 || missed.length > 0}
              className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream active:bg-ink/80 disabled:opacity-60"
            >
              {pending > 0
                ? t('Zählungen werden gespeichert …')
                : t('Differenzen prüfen und abschliessen')}
            </button>
          )}
        </>
      )}

      {open && reviewing && (
        <Review
          stocktake={stocktake}
          nameOf={nameOf}
          uncounted={uncounted}
          onUncounted={setUncounted}
          busy={busy || pending > 0}
          onClose={() => void finish('close')}
          onCancelStocktake={() => void finish('cancel')}
          onBack={() => setReviewing(false)}
        />
      )}

      {stocktake.status !== 'cancelled' && !reviewing && (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void exportList('pdf')}
            className="min-h-12 flex-1 rounded-xl border border-line active:bg-sand"
          >
            {open ? t('Zwischenstand als PDF') : t('Inventurliste als PDF')}
          </button>
          <button
            type="button"
            onClick={() => void exportList('csv')}
            className="min-h-12 flex-1 rounded-xl border border-line active:bg-sand"
          >
            CSV
          </button>
        </div>
      )}

      {!open && names.size > 0 && stocktake.status === 'closed' && (
        <Totals stocktake={stocktake} names={names} />
      )}
    </div>
  );
}

function Review({
  stocktake,
  nameOf,
  uncounted,
  onUncounted,
  busy,
  onClose,
  onCancelStocktake,
  onBack,
}: {
  stocktake: Stocktake;
  nameOf: (l: StocktakeLine) => string;
  uncounted: 'zero' | 'keep';
  onUncounted: (u: 'zero' | 'keep') => void;
  busy: boolean;
  onClose: () => void;
  onCancelStocktake: () => void;
  onBack: () => void;
}) {
  const differences = stocktake.lines.filter((l) => l.counted !== null && l.difference !== 0);
  const missing = stocktake.lines.filter((l) => l.counted === null);
  const values = showsValues(stocktake);
  const sum = differences.reduce((s, l) => s + (l.value ?? 0), 0);
  const { t, money, place } = useFormat();
  return (
    <section className="space-y-4">
      <h3 className="text-lg font-semibold">
        {t('Differenzen ({count})', { count: differences.length })}
      </h3>
      {differences.length === 0 ? (
        <p className="text-muted">{t('Keine Differenzen bei den gezählten Artikeln.')}</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-white">
          {differences.map((l) => (
            <li key={`${l.variantId}/${l.location}`} className="flex justify-between gap-3 p-3">
              <span className="min-w-0">
                <span className="block truncate">{nameOf(l)}</span>
                <span className="block text-sm text-muted">
                  {place(l.location)} · {t('Soll {n}', { n: l.expected ?? 0 })} ·{' '}
                  {t('Ist {n}', { n: l.counted ?? 0 })}
                </span>
              </span>
              <span className="shrink-0 text-right tabular-nums">
                <span className={l.difference! < 0 ? 'text-bad' : 'text-good'}>
                  {l.difference! > 0 ? `+${l.difference}` : l.difference}
                </span>
                {values && (
                  <span className="block text-sm text-muted">
                    {l.value === null ? t('kein EP') : money(l.value)}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {values && (
        <p className="px-1">
          {t('Differenzwert gezählter Artikel: {amount}', {
            amount: money(sum),
          })}
        </p>
      )}
      {missing.length > 0 && (
        <fieldset className="space-y-2 rounded-2xl border border-line bg-white p-4">
          <legend className="px-1 font-semibold">
            {t('Nicht gezählt ({count})', { count: missing.length })}
          </legend>
          <ul className="max-h-48 overflow-y-auto text-sm text-muted">
            {missing.slice(0, 200).map((l) => (
              <li key={`${l.variantId}/${l.location}`}>
                {nameOf(l)} · {place(l.location)} · {t('Soll {n}', { n: l.expected ?? '–' })}
              </li>
            ))}
            {missing.length > 200 && (
              <li>{t('… und {count} weitere', { count: missing.length - 200 })}</li>
            )}
          </ul>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="uncounted"
              checked={uncounted === 'keep'}
              onChange={() => onUncounted('keep')}
            />
            {t('Bestand unverändert lassen (später nachzählen)')}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="uncounted"
              checked={uncounted === 'zero'}
              onChange={() => onUncounted('zero')}
            />
            {t('Bestand auf 0 setzen (nicht vorhanden)')}
          </label>
        </fieldset>
      )}
      <button
        type="button"
        disabled={busy}
        onClick={onClose}
        className="min-h-14 w-full rounded-2xl bg-ink text-lg font-medium text-cream disabled:opacity-50"
      >
        {t('Inventur abschliessen und buchen')}
      </button>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onBack}
          className="min-h-12 flex-1 rounded-xl border border-line active:bg-sand"
        >
          {t('Weiter zählen')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancelStocktake}
          className="min-h-12 flex-1 rounded-xl border border-bad text-bad active:bg-bad/10"
        >
          {t('Inventur abbrechen')}
        </button>
      </div>
    </section>
  );
}

function Totals({ stocktake, names }: { stocktake: Stocktake; names: Map<string, VariantInfo> }) {
  const values = showsValues(stocktake);
  const { t, money, place } = useFormat();
  return (
    <dl className="divide-y divide-line rounded-2xl border border-line bg-white">
      {totals(listRows(stocktake, names)).map((total) => (
        <div key={total.location} className="flex justify-between p-3">
          <dt>{place(total.location)}</dt>
          <dd className="text-right tabular-nums">
            {t('{count} Stück', { count: total.counted })}
            {values && (
              <span className="block text-sm text-muted">
                {t('Lagerwert {amount}', { amount: money(total.stockValue) })}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
