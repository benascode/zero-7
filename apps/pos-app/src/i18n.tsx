import {
  DEFAULT_LOCALE,
  formatChf,
  isLocale,
  LOCALES,
  type Locale,
  type Rappen,
} from '@zero7/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { translate, type MessageKey, type Params, type Translate } from './translate';

export type { MessageKey, Params, Translate };
export const LANGUAGE_NAMES: ReadonlyMap<Locale, string> = new Map([
  ['de', 'Deutsch'],
  ['en', 'English'],
  ['fr', 'Français'],
  ['it', 'Italiano'],
]);

const STORAGE_KEY = 'zero7.locale';

/** Saved choice, else the browser language, else German. */
export function initialLocale(saved: string | null, languages: readonly string[]): Locale {
  if (saved && isLocale(saved)) return saved;
  for (const language of languages) {
    const code = (language.split('-')[0] ?? '').toLowerCase();
    if (isLocale(code)) return code;
  }
  return DEFAULT_LOCALE;
}

interface I18n {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  /** Translates a catalog text. */
  t: (key: MessageKey, params?: Params) => string;
  /** Translates any text that may be in the catalogs (e.g. messages of a service). */
  tr: Translate;
  chf: (amount: Rappen) => string;
  /** BCP 47 tag for Intl (e.g. de-CH). */
  tag: string;
}

const I18nContext = createContext<I18n | null>(null);

/** The saved language; storage may be blocked (private mode, policies): then none. */
function savedLocale(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() =>
    initialLocale(savedLocale(), navigator.languages ?? [navigator.language]),
  );
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Not saved: the choice holds until the app is reloaded.
    }
  }, []);
  const value = useMemo<I18n>(() => {
    const tag = `${locale}-CH`;
    return {
      locale,
      setLocale,
      t: (key, params) => translate(locale, key, params),
      tr: (text, params) => translate(locale, text, params),
      chf: (amount) => formatChf(amount, tag),
      tag,
    };
  }, [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const i18n = useContext(I18nContext);
  if (!i18n) throw new Error('useI18n outside I18nProvider');
  return i18n;
}

export { LOCALES };
