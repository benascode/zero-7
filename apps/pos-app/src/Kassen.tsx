import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './api/client';
import { Buchhaltung } from './Buchhaltung';
import {
  connectReader,
  createPairing,
  createRegister,
  fetchRegisters,
  fetchSettings,
  type ManagedRegister,
  type PosSettings,
} from './api/pos';
import { locationLabel } from './pdf/stocktake-list';
import { useI18n } from './i18n';
import { hasCentralRegister, pairingTime, registerKind } from './registers';

/** Store management: create registers and pairing codes for new devices (spec A2). */
export function Kassen({ active }: { active: boolean }) {
  const [registers, setRegisters] = useState<ManagedRegister[] | undefined>(undefined);
  const [name, setName] = useState('');
  const [cashDrawer, setCashDrawer] = useState(false);
  const [location, setLocation] = useState<ManagedRegister['location']>('shop');
  const [pairing, setPairing] = useState<{
    register: string;
    code: string;
    until: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The outcome of copying a code (no clipboard: the code stays to type).
  const [copied, setCopied] = useState<{ code: string; ok: boolean } | null>(null);
  // A late answer for an older code does not change the feedback of the current one.
  const shownCode = useRef<string | null>(null);
  shownCode.current = pairing?.code ?? null;
  const copyResult = (code: string, ok: boolean) => {
    if (shownCode.current === code) setCopied({ code, ok });
  };
  const [busy, setBusy] = useState(false);
  // Card payments through Stripe: each register needs its reader.
  const [settings, setSettings] = useState<PosSettings | null>(null);
  useEffect(() => {
    if (!active) return;
    fetchSettings().then(setSettings, () => setSettings(null));
  }, [active]);
  const { t, tr, tag } = useI18n();
  // Current language for late answers; a language change does not reload the list.
  const translate = useRef(tr);
  useEffect(() => {
    translate.current = tr;
  }, [tr]);

  // Only the newest request may set the list (an older answer can arrive later).
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const list = await fetchRegisters();
      if (request !== latest.current) return;
      setRegisters(list);
      // Only one central register: a choice made while the list was loading is dropped.
      if (hasCentralRegister(list)) setCashDrawer(false);
    } catch (e) {
      if (request === latest.current) setError(errorText(e, translate.current));
    }
  }, []);

  // Fresh on every visit: a device paired meanwhile changes the list.
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e, tr));
    } finally {
      setBusy(false);
    }
  };

  const central = hasCentralRegister(registers ?? []);

  return (
    <div className="mx-auto flex h-full max-w-xl flex-col gap-6 overflow-y-auto p-4">
      <section className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">{t('Kassen')}</h1>
        {registers === undefined && !error && <p className="text-muted">{t('Lädt …')}</p>}
        {registers?.length === 0 && (
          <p className="text-muted">{t('Noch keine Kasse. Zuerst die zentrale Kasse anlegen.')}</p>
        )}
        <ul className="flex flex-col gap-2">
          {registers?.map((r) => (
            <li
              key={r.id}
              className="flex items-center gap-3 rounded-xl border border-line bg-white px-4 py-3"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{r.name}</span>
                <span className="block text-sm text-muted">
                  {t(registerKind(r))} · {t(locationLabel(r.location))} ·{' '}
                  {r.paired ? t('Gerät gekoppelt') : t('kein Gerät gekoppelt')}
                  {settings?.cardPayments === 'stripe' &&
                    ` · ${r.cardReader ? t('Kartenleser verbunden') : t('kein Kartenleser')}`}
                </span>
              </span>
              {settings?.cardPayments === 'stripe' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      // Test mode: a simulated reader; otherwise the code on the reader's screen.
                      const code = settings.testMode
                        ? undefined
                        : window.prompt(t('Registrierungscode vom Bildschirm des Kartenlesers'));
                      if (code === null) return;
                      await connectReader(r.id, code);
                      await load();
                    })
                  }
                  className="min-h-11 shrink-0 rounded-xl border border-line px-3 text-sm active:bg-sand disabled:opacity-50"
                >
                  {r.cardReader
                    ? t('Kartenleser ersetzen')
                    : settings.testMode
                      ? t('Testleser verbinden')
                      : t('Kartenleser verbinden')}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const p = await createPairing(r.id);
                    setPairing({ register: r.name, code: p.code, until: p.expiresAt });
                    setCopied(null);
                  })
                }
                className="min-h-11 shrink-0 rounded-xl border border-line px-3 text-sm active:bg-sand disabled:opacity-50"
              >
                {t('Koppel-Code')}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {pairing && (
        <section
          aria-live="polite"
          className="flex flex-col gap-1 rounded-2xl bg-ink px-5 py-4 text-cream"
        >
          <p className="text-sm">
            {t('Code für «{register}», gültig bis {time} Uhr', {
              register: pairing.register,
              time: pairingTime(pairing.until, tag),
            })}
          </p>
          <p className="font-mono text-3xl tracking-widest">{pairing.code}</p>
          <button
            type="button"
            onClick={() => {
              // Only the code: a pasted note with it would also work, but needs extracting.
              const code = pairing.code;
              if (!navigator.clipboard) return copyResult(code, false);
              navigator.clipboard.writeText(code).then(
                () => copyResult(code, true),
                () => copyResult(code, false),
              );
            }}
            className="min-h-11 self-start rounded-xl border border-cream/40 px-4 text-sm"
          >
            {copied?.code !== pairing.code
              ? t('Code kopieren')
              : copied.ok
                ? t('Code kopiert')
                : t('Kopieren nicht möglich – Code abtippen')}
          </button>
          <p className="text-sm">
            {t(
              'Auf dem neuen Gerät anmelden und den Code unter «Gerät als Kasse koppeln» eingeben. Ein bisher gekoppeltes Gerät verliert die Kasse.',
            )}
          </p>
          <button
            type="button"
            onClick={() => setPairing(null)}
            className="mt-2 min-h-11 self-start rounded-xl border border-cream/40 px-4 text-sm"
          >
            {t('Schliessen')}
          </button>
        </section>
      )}

      <form
        className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await createRegister({ name: name.trim(), cashDrawer, location });
            setName('');
            setCashDrawer(false);
            await load();
          });
        }}
      >
        <h2 className="font-semibold">{t('Neue Kasse')}</h2>
        <label htmlFor="register-name">{t('Name')}</label>
        <input
          id="register-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={100}
          placeholder={t('z. B. Mobile Kasse 2')}
          autoComplete="off"
          className="min-h-12 rounded-xl border border-line px-4"
        />
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            checked={cashDrawer}
            disabled={central || registers === undefined}
            onChange={(e) => setCashDrawer(e.target.checked)}
            className="size-5"
          />
          <span>
            {t('Zentrale Kasse mit Bargeld')}
            {central && <span className="block text-sm text-muted">{t('gibt es bereits')}</span>}
          </span>
        </label>
        <label htmlFor="register-location">
          {t('Lagerort (Verkäufe buchen den Bestand hier aus)')}
        </label>
        <select
          id="register-location"
          value={location}
          onChange={(e) => setLocation(e.target.value as ManagedRegister['location'])}
          className="min-h-12 rounded-xl border border-line bg-white px-4"
        >
          <option value="shop">{t(locationLabel('shop'))}</option>
          <option value="storeroom">{t(locationLabel('storeroom'))}</option>
        </select>
        <button
          type="submit"
          disabled={busy || !name.trim()}
          className="min-h-12 rounded-xl bg-ink px-4 font-medium text-cream disabled:opacity-50"
        >
          {t('Kasse anlegen')}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-bad">
          {error}
        </p>
      )}

      <Buchhaltung active={active} />
    </div>
  );
}
