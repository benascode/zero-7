import { describe, expect, it as test } from 'vitest';
import { en } from './locales/en';
import { fr } from './locales/fr';
import { it } from './locales/it';
import { german, translate } from './translate';

const catalogs = { en, fr, it };
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

// Every source file of the app, to find catalog entries no code uses any more.
const sources = Object.entries(
  import.meta.glob<string>(['./**/*.{ts,tsx}', '!./**/*.test.*', '!./locales/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }),
);
// Texts that come as data from the server (base data), translated via tr().
const DATA_TEXTS = new Set(['Reduzierter Satz', 'Steuerfrei']);

describe('catalogs', () => {
  for (const [locale, catalog] of Object.entries(catalogs)) {
    test(`${locale} keeps the placeholders of every text`, () => {
      for (const [key, value] of Object.entries(catalog)) {
        expect(value.trim(), key).not.toBe('');
        expect(placeholders(value), key).toEqual(placeholders(key));
      }
    });
  }

  test('every text is used in the code', () => {
    const quoted = (key: string) => [`'${key}'`, JSON.stringify(key)];
    const unused = Object.keys(fr).filter(
      (key) =>
        !DATA_TEXTS.has(key) &&
        !sources.some(([, code]) => quoted(key).some((q) => code.includes(q))),
    );
    expect(unused).toEqual([]);
  });
});

describe('translate', () => {
  test('fills parameters in German and in the catalog language', () => {
    expect(translate('de', '{name} hinzugefügt', { name: 'Body' })).toBe('Body hinzugefügt');
    expect(translate('fr', '{name} hinzugefügt', { name: 'Body' })).toBe('Body ajouté');
    expect(german('Seite {page} von {pages}', { page: 1, pages: 2 })).toBe('Seite 1 von 2');
  });

  test('leaves texts outside the catalogs and unknown parameters as they are', () => {
    expect(translate('en', 'Laden Zürich')).toBe('Laden Zürich');
    expect(translate('it', 'Kasse')).toBe('Cassa');
    expect(translate('en', 'Ungültiger Code {code}')).toBe('Invalid code {code}');
  });
});
