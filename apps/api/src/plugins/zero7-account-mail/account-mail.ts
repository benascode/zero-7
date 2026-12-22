import { DEFAULT_LOCALE, LOCALES, type Locale } from '@zero7/shared';

/** One rendered e-mail; plain JSON, so it can wait in the job queue. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** The account mails; each carries a one-time token in its link. */
export type AccountMailKind =
  | 'verify-account'
  | 'reset-password'
  | 'confirm-email-change'
  | 'admin-reset-password'
  | 'admin-invite';

export interface AccountMailInput {
  kind: AccountMailKind;
  to: string;
  token: string;
  /** Language of the request (Vendure `languageCode`); others fall back to German. */
  languageCode?: string;
  /** Only for invites: when the link stops working. */
  expiresAt?: Date;
}

/**
 * What waits in the job queue: the mail is rendered by the worker. The token sits in the
 * field Vendure itself uses for it, so the Admin API (job list) shows it as "[redacted]";
 * a rendered text or link would be readable there.
 */
export interface AccountMailJob {
  kind: AccountMailKind;
  to: string;
  languageCode?: string;
  /** ISO time, only for invites. */
  expiresAt?: string;
  verificationToken?: string;
  passwordResetToken?: string;
  identifierChangeToken?: string;
}

export function accountMailJob(input: AccountMailInput): AccountMailJob {
  const job: AccountMailJob = { kind: input.kind, to: input.to };
  if (input.languageCode) job.languageCode = input.languageCode;
  if (input.expiresAt) job.expiresAt = input.expiresAt.toISOString();
  switch (input.kind) {
    case 'verify-account':
    case 'admin-invite':
      job.verificationToken = input.token;
      break;
    case 'reset-password':
    case 'admin-reset-password':
      job.passwordResetToken = input.token;
      break;
    case 'confirm-email-change':
      job.identifierChangeToken = input.token;
      break;
  }
  return job;
}

/** Back from the queue; undefined if the job carries no token. */
export function accountMailInput(job: AccountMailJob): AccountMailInput | undefined {
  const token = job.verificationToken ?? job.passwordResetToken ?? job.identifierChangeToken;
  if (!token) return undefined;
  return {
    kind: job.kind,
    to: job.to,
    token,
    languageCode: job.languageCode,
    expiresAt: job.expiresAt ? new Date(job.expiresAt) : undefined,
  };
}

export interface AccountMailUrls {
  shopUrl: string;
  apiUrl: string;
}

/** Escapes text for HTML element content and quoted attributes. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function localeOf(languageCode: string | undefined): Locale {
  return LOCALES.find((l) => l === languageCode) ?? DEFAULT_LOCALE;
}

interface Text {
  subject: string;
  intro: string;
  action: string;
  ignore: string;
}

type Texts = Record<AccountMailKind, Text> & {
  greeting: string;
  closing: string;
  expires: (date: string) => string;
};

const texts = new Map<Locale, Texts>(
  Object.entries({
    de: {
      greeting: 'Guten Tag',
      closing: 'Freundliche Grüsse\nIhr zero-7 Team',
      expires: (date) => `Der Link gilt bis ${date}.`,
      'verify-account': {
        subject: 'Bitte bestätigen Sie Ihre E-Mail-Adresse',
        intro:
          'Vielen Dank für Ihre Anmeldung bei zero-7. Bitte bestätigen Sie Ihre E-Mail-Adresse.',
        action: 'E-Mail-Adresse bestätigen',
        ignore: 'Haben Sie sich nicht angemeldet? Dann können Sie diese E-Mail ignorieren.',
      },
      'reset-password': {
        subject: 'Neues Passwort für Ihr zero-7 Konto',
        intro: 'Für Ihr Konto wurde ein neues Passwort angefordert.',
        action: 'Neues Passwort wählen',
        ignore: 'Haben Sie nichts angefordert? Dann bleibt Ihr Passwort unverändert.',
      },
      'confirm-email-change': {
        subject: 'Bitte bestätigen Sie Ihre neue E-Mail-Adresse',
        intro: 'Für Ihr zero-7 Konto wurde diese neue E-Mail-Adresse angegeben.',
        action: 'Neue E-Mail-Adresse bestätigen',
        ignore: 'Haben Sie nichts geändert? Dann bleibt die bisherige Adresse gültig.',
      },
      'admin-reset-password': {
        subject: 'Neues Passwort für die zero-7 Verwaltung',
        intro: 'Für Ihren Zugang zur Verwaltung wurde ein neues Passwort angefordert.',
        action: 'Neues Passwort wählen',
        ignore: 'Haben Sie nichts angefordert? Dann bleibt Ihr Passwort unverändert.',
      },
      'admin-invite': {
        subject: 'Einladung in die zero-7 Verwaltung',
        intro: 'Sie wurden in die Verwaltung von zero-7 eingeladen.',
        action: 'Einladung annehmen',
        ignore: 'Erwarten Sie keine Einladung? Dann können Sie diese E-Mail ignorieren.',
      },
    },
    en: {
      greeting: 'Hello',
      closing: 'Kind regards\nYour zero-7 team',
      expires: (date) => `The link works until ${date}.`,
      'verify-account': {
        subject: 'Please confirm your e-mail address',
        intro: 'Thank you for signing up at zero-7. Please confirm your e-mail address.',
        action: 'Confirm e-mail address',
        ignore: 'Did not sign up? Then you can ignore this e-mail.',
      },
      'reset-password': {
        subject: 'New password for your zero-7 account',
        intro: 'A new password was requested for your account.',
        action: 'Choose a new password',
        ignore: 'Did not request anything? Then your password stays as it is.',
      },
      'confirm-email-change': {
        subject: 'Please confirm your new e-mail address',
        intro: 'This new e-mail address was entered for your zero-7 account.',
        action: 'Confirm new e-mail address',
        ignore: 'Did not change anything? Then the previous address stays valid.',
      },
      'admin-reset-password': {
        subject: 'New password for the zero-7 back office',
        intro: 'A new password was requested for your back office access.',
        action: 'Choose a new password',
        ignore: 'Did not request anything? Then your password stays as it is.',
      },
      'admin-invite': {
        subject: 'Invitation to the zero-7 back office',
        intro: 'You have been invited to the zero-7 back office.',
        action: 'Accept invitation',
        ignore: 'Not expecting an invitation? Then you can ignore this e-mail.',
      },
    },
    fr: {
      greeting: 'Bonjour',
      closing: 'Meilleures salutations\nVotre équipe zero-7',
      expires: (date) => `Le lien est valable jusqu’au ${date}.`,
      'verify-account': {
        subject: 'Veuillez confirmer votre adresse e-mail',
        intro: 'Merci pour votre inscription chez zero-7. Veuillez confirmer votre adresse e-mail.',
        action: 'Confirmer l’adresse e-mail',
        ignore: 'Vous ne vous êtes pas inscrit·e ? Vous pouvez ignorer cet e-mail.',
      },
      'reset-password': {
        subject: 'Nouveau mot de passe pour votre compte zero-7',
        intro: 'Un nouveau mot de passe a été demandé pour votre compte.',
        action: 'Choisir un nouveau mot de passe',
        ignore: 'Vous n’avez rien demandé ? Votre mot de passe reste inchangé.',
      },
      'confirm-email-change': {
        subject: 'Veuillez confirmer votre nouvelle adresse e-mail',
        intro: 'Cette nouvelle adresse e-mail a été indiquée pour votre compte zero-7.',
        action: 'Confirmer la nouvelle adresse',
        ignore: 'Vous n’avez rien modifié ? L’ancienne adresse reste valable.',
      },
      'admin-reset-password': {
        subject: 'Nouveau mot de passe pour l’administration zero-7',
        intro: 'Un nouveau mot de passe a été demandé pour votre accès à l’administration.',
        action: 'Choisir un nouveau mot de passe',
        ignore: 'Vous n’avez rien demandé ? Votre mot de passe reste inchangé.',
      },
      'admin-invite': {
        subject: 'Invitation à l’administration zero-7',
        intro: 'Vous avez été invité·e à l’administration de zero-7.',
        action: 'Accepter l’invitation',
        ignore: 'Vous n’attendez pas d’invitation ? Vous pouvez ignorer cet e-mail.',
      },
    },
    it: {
      greeting: 'Buongiorno',
      closing: 'Cordiali saluti\nIl team di zero-7',
      expires: (date) => `Il link è valido fino al ${date}.`,
      'verify-account': {
        subject: 'Confermi il suo indirizzo e-mail',
        intro: 'Grazie per la registrazione presso zero-7. Confermi il suo indirizzo e-mail.',
        action: 'Confermare l’indirizzo e-mail',
        ignore: 'Non si è registrato/a? Può ignorare questa e-mail.',
      },
      'reset-password': {
        subject: 'Nuova password per il suo conto zero-7',
        intro: 'È stata richiesta una nuova password per il suo conto.',
        action: 'Scegliere una nuova password',
        ignore: 'Non ha richiesto nulla? La sua password resta invariata.',
      },
      'confirm-email-change': {
        subject: 'Confermi il suo nuovo indirizzo e-mail',
        intro: 'Questo nuovo indirizzo e-mail è stato indicato per il suo conto zero-7.',
        action: 'Confermare il nuovo indirizzo',
        ignore: 'Non ha modificato nulla? L’indirizzo precedente resta valido.',
      },
      'admin-reset-password': {
        subject: 'Nuova password per l’amministrazione zero-7',
        intro: 'È stata richiesta una nuova password per il suo accesso all’amministrazione.',
        action: 'Scegliere una nuova password',
        ignore: 'Non ha richiesto nulla? La sua password resta invariata.',
      },
      'admin-invite': {
        subject: 'Invito all’amministrazione zero-7',
        intro: 'È stato/a invitato/a all’amministrazione di zero-7.',
        action: 'Accettare l’invito',
        ignore: 'Non si aspetta un invito? Può ignorare questa e-mail.',
      },
    },
  } satisfies Record<Locale, Texts>) as [Locale, Texts][],
);

function path(kind: AccountMailKind): string {
  switch (kind) {
    case 'verify-account':
      return '/konto/verifizieren';
    case 'reset-password':
      return '/konto/passwort-zuruecksetzen';
    case 'confirm-email-change':
      return '/konto/email-bestaetigen';
    case 'admin-reset-password':
      return '/dashboard/reset-password';
    case 'admin-invite':
      return '/dashboard/accept-invite';
  }
}

function textOf(t: Texts, kind: AccountMailKind): Text {
  switch (kind) {
    case 'verify-account':
      return t['verify-account'];
    case 'reset-password':
      return t['reset-password'];
    case 'confirm-email-change':
      return t['confirm-email-change'];
    case 'admin-reset-password':
      return t['admin-reset-password'];
    case 'admin-invite':
      return t['admin-invite'];
  }
}

/** The link with the token: shop pages carry the language prefix (German has none). */
export function accountLink(
  kind: AccountMailKind,
  token: string,
  locale: Locale,
  urls: AccountMailUrls,
): string {
  const query = `?token=${encodeURIComponent(token)}`;
  const base = (url: string) => url.replace(/\/+$/, '');
  if (kind === 'admin-reset-password' || kind === 'admin-invite') {
    return `${base(urls.apiUrl)}${path(kind)}${query}`;
  }
  const prefix = locale === DEFAULT_LOCALE ? '' : `/${locale}`;
  return `${base(urls.shopUrl)}${prefix}${path(kind)}${query}`;
}

export function accountMail(input: AccountMailInput, urls: AccountMailUrls): Mail {
  const locale = localeOf(input.languageCode);
  const t = texts.get(locale) ?? texts.get(DEFAULT_LOCALE)!;
  const m = textOf(t, input.kind);
  const link = accountLink(input.kind, input.token, locale, urls);
  const expires = input.expiresAt
    ? t.expires(
        input.expiresAt.toLocaleString(`${locale}-CH`, {
          timeZone: 'Europe/Zurich',
          dateStyle: 'long',
          timeStyle: 'short',
        }),
      )
    : undefined;
  const paragraphs = [m.intro, ...(expires ? [expires] : [])];
  const text = [
    `${t.greeting}`,
    '',
    ...paragraphs,
    '',
    `${m.action}: ${link}`,
    '',
    m.ignore,
    '',
    t.closing,
  ].join('\n');
  const p = (s: string) => `<p>${escapeHtml(s).replaceAll('\n', '<br>')}</p>`;
  const html = [
    `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"><title>${escapeHtml(m.subject)}</title></head>`,
    '<body style="font-family:Helvetica,Arial,sans-serif;color:#262626;line-height:1.5;max-width:560px">',
    p(t.greeting),
    ...paragraphs.map(p),
    `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#1f2937;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(m.action)}</a></p>`,
    p(m.ignore),
    p(t.closing),
    '</body></html>',
  ].join('\n');
  return { to: input.to, subject: m.subject, text, html };
}
