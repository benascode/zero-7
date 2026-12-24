import { msg } from '../translate';

/**
 * Business messages the API sends in German (product capture, admin API). The app shows them
 * via tr(); listed here so the catalogs translate every one of them (msg() fails the type check
 * for a text without translations).
 */
export const SERVER_MESSAGES = [
  msg('Kein freier eigener Strichcode gefunden'),
  msg('Die Kurzerfassung ist nur im Standardkanal möglich'),
  msg('Dieser Strichcode ist bereits einem Artikel zugeordnet'),
  msg('Unbekannte Kategorie'),
  msg('Artikel nicht gefunden'),
  msg('Dieser Artikel hat keine Grösse oder Farbe; eine weitere Variante ist hier nicht möglich'),
  msg(
    'Dieser Artikel hat Optionen, die die Kurzerfassung nicht kennt; bitte im Dashboard erfassen',
  ),
  msg('Dieser Artikel hat keine Grösse'),
  msg('Dieser Artikel hat keine Farbe'),
  msg('Unbekannte MWST-Kategorie'),
  msg('MWST-Kategorie fehlt'),
  msg('Ungültiger Strichcode: Länge oder Prüfziffer stimmt nicht'),
  msg('Verkaufspreis fehlt oder ist ungültig'),
  msg('Name ist zu lang'),
  msg('Grösse oder Farbe ist zu lang'),
  msg('Grösse und Farbe brauchen Buchstaben oder Ziffern'),
  msg('Kategorie fehlt'),
] as const;
