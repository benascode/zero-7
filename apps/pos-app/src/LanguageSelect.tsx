import { LOCALES, type Locale } from '@zero7/shared';
import { LANGUAGE_NAMES, useI18n } from './i18n';

/** Language of the till for this device (saved in the browser). */
export function LanguageSelect({ className = '' }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();
  return (
    <select
      aria-label={t('Sprache')}
      value={locale}
      onChange={(e) => setLocale(e.target.value as Locale)}
      className={`min-h-11 rounded-xl border border-line bg-white px-2 text-sm ${className}`}
    >
      {LOCALES.map((l) => (
        <option key={l} value={l} lang={l}>
          {LANGUAGE_NAMES.get(l) ?? l}
        </option>
      ))}
    </select>
  );
}
