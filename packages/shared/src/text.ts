/**
 * Cuts a text to at most `max` UTF-16 units without splitting a surrogate pair (an
 * unpaired surrogate is invalid in PostgreSQL JSON and would fail the transaction).
 */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
