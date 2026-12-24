import type { Locale } from '@zero7/shared';
import { en } from './locales/en';
import { fr } from './locales/fr';
import { it } from './locales/it';

/**
 * Texts of the till in the four languages of the shop. The German text is the key (gettext
 * style): the catalogs translate it, `{name}` marks a parameter. Pure module (also for PDFs).
 */
export type MessageKey = keyof typeof fr;
export type Params = Record<string, string | number>;
/** Translates a German text (catalog key or a service message). */
export type Translate = (text: string, params?: Params) => string;

const CATALOGS: ReadonlyMap<Locale, ReadonlyMap<string, string>> = new Map(
  Object.entries({ en, fr, it } satisfies Record<
    Exclude<Locale, 'de'>,
    Record<MessageKey, string>
  >).map(([locale, catalog]) => [locale as Locale, new Map(Object.entries(catalog))]),
);

const fill = (template: string, params?: Params): string => {
  if (!params) return template;
  const values = new Map(Object.entries(params));
  return template.replace(/\{(\w+)\}/g, (all, name: string) => String(values.get(name) ?? all));
};

/** The translation of a text; texts outside the catalogs (e.g. data) stay as they are. */
export function translate(locale: Locale, text: string, params?: Params): string {
  return fill(CATALOGS.get(locale)?.get(text) ?? text, params);
}

/** German (the keys themselves) with parameters filled: the default of pure helpers. */
export const german: Translate = (text, params) => fill(text, params);

/** Marks a text to translate later (e.g. an error message): checked against the catalogs. */
export const msg = <K extends MessageKey>(key: K): K => key;
