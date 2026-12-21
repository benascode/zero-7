import { env } from './env';

export interface LegalSection {
  h: string;
  p: string[];
}

/** Operator details from the settings, for the placeholders in the legal texts. */
export function operator() {
  const e = env();
  return {
    name: e.STORE_LEGAL_NAME ?? 'zero-7',
    email: e.STORE_EMAIL ?? '',
    phone: e.STORE_PHONE,
    uid: e.STORE_UID,
    representative: e.STORE_REPRESENTATIVE,
  };
}

/** Replaces {operator} and {email} in raw message text (sections come from t.raw). */
export function fillLegal(
  sections: LegalSection[],
  op: { name: string; email: string },
): LegalSection[] {
  const fill = (s: string) => s.replaceAll('{operator}', op.name).replaceAll('{email}', op.email);
  return sections.map((s) => ({ h: fill(s.h), p: s.p.map(fill) }));
}
