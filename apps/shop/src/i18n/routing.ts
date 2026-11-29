import { DEFAULT_LOCALE, LOCALES } from '@zero7/shared';
import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  // Deutsch ohne Präfix (/), andere Sprachen mit (/en, /fr, /it)
  localePrefix: 'as-needed',
});
