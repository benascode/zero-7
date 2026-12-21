import { DEFAULT_LOCALE, LOCALES } from '@zero7/shared';
import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  // German without prefix (/), other languages with one (/en, /fr, /it)
  localePrefix: 'as-needed',
  // Language preference only (not sensitive); next-intl does not offer httpOnly.
  localeCookie: { sameSite: 'lax', secure: process.env.NODE_ENV === 'production' },
});
