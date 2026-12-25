/** Pairing codes of a till device: unambiguous characters only (no 0/O, 1/I/L), ten of them. */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 10;

/** Upper case without separators: "abcd-efgh 23" is "ABCDEFGH23". */
export function normalisePairingCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const isPairingCode = (s: string) =>
  s.length === PAIRING_CODE_LENGTH && [...s].every((c) => PAIRING_ALPHABET.includes(c));

/** The distinct codes among the candidates. */
const codesIn = (candidates: string[]) =>
  new Set(candidates.map(normalisePairingCode).filter(isPairingCode));

/**
 * The pairing code in what was pasted: the input itself (spaces and dashes allowed); else a line
 * that is only a code, as in the note of store management ("Code für «Kasse 1» …", then the code
 * on its own line); else the one word of letters, digits and dashes that is a code. Undefined
 * when none or several are found (a register named "Hauptkasse" in a sentence is no code).
 */
export function extractPairingCode(input: string): string | undefined {
  const whole = normalisePairingCode(input);
  if (isPairingCode(whole)) return whole;
  const lines = input.split(/\r?\n/).map((l) => l.trim());
  // Code lines decide when there are any: two of them are ambiguous, never a word elsewhere.
  let codes = codesIn(lines.filter((l) => /^[A-Za-z0-9 -]+$/.test(l)));
  if (codes.size === 0)
    codes = codesIn(input.split(/\s+/).filter((w) => /^[A-Za-z0-9-]+$/.test(w)));
  return codes.size === 1 ? [...codes][0] : undefined;
}
