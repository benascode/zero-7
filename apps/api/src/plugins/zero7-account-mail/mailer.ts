import nodemailer from 'nodemailer';
import type { Mail } from './account-mail';

/**
 * The mail server refused the recipient for good (SMTP 5xx at RCPT TO): a retry cannot
 * help. The message holds only the code, never the server's text (it often repeats the
 * address).
 */
export class PermanentMailError extends Error {
  constructor(readonly responseCode: number) {
    super(`mail refused permanently (SMTP ${responseCode})`);
    this.name = 'PermanentMailError';
  }
}

/** Keeps only codes of a nodemailer error, so retry logs carry no address or token. */
export function classify(err: unknown): Error {
  const e = err as { responseCode?: unknown; code?: unknown; command?: unknown };
  const status = typeof e.responseCode === 'number' ? e.responseCode : undefined;
  const command = typeof e.command === 'string' ? e.command : '';
  if (status !== undefined && status >= 500 && status < 600) {
    // nodemailer also reports MAIL FROM and DATA failures as EENVELOPE: only RCPT TO counts.
    if (/^RCPT\b/i.test(command)) return new PermanentMailError(status);
  }
  const code = typeof e.code === 'string' ? e.code : 'unknown';
  return new Error(`mail not sent (${code}${status === undefined ? '' : ` SMTP ${status}`})`);
}

export interface MailSettings {
  host?: string;
  port: number;
  user?: string;
  password?: string;
  from: string;
  /** Staging and production: STARTTLS is mandatory (no plaintext fallback). */
  requireTls: boolean;
  /** PEM of a private CA the mail server's certificate comes from (default: public CAs). */
  ca?: string;
}

/** Sends one e-mail; resolves false when no SMTP server is set (sending disabled). */
export type SendMail = (mail: Mail) => Promise<boolean>;

export function createMailer(settings: MailSettings): SendMail {
  if (!settings.host) return () => Promise.resolve(false);
  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    // 465 = implicit TLS, otherwise STARTTLS (mandatory outside development, where Mailpit
    // listens without TLS).
    secure: settings.port === 465,
    requireTLS: settings.requireTls && settings.port !== 465,
    tls: { minVersion: 'TLSv1.2', ...(settings.ca ? { ca: settings.ca } : {}) },
    auth: settings.user ? { user: settings.user, pass: settings.password ?? '' } : undefined,
  });
  return async (mail) => {
    try {
      await transport.sendMail({ from: settings.from, ...mail });
      return true;
    } catch (err) {
      throw classify(err);
    }
  };
}
