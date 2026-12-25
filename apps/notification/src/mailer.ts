import { readFileSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { Env } from './env.js';
import type { Mail } from './templates.js';

/**
 * The mail server refused the message for good (SMTP 5xx, e.g. an unknown address): a
 * retry cannot help. The message holds only the code, never the server's text (which
 * often repeats the address).
 */
export class PermanentMailError extends Error {
  constructor(readonly responseCode: number) {
    super(`mail refused permanently (SMTP ${responseCode})`);
    this.name = 'PermanentMailError';
  }
}

/**
 * Only a recipient refused for good (5xx at RCPT TO) is permanent:
 * login, connection and session errors stay retryable, so a fixed setting still delivers.
 * Either way the error keeps only codes, never the server's text (it often repeats the
 * address), so retry logs carry no address.
 */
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

/** Sends one e-mail; returns the SMTP message id, or undefined if sending is disabled. */
export interface Mailer {
  send(mail: Mail): Promise<string | undefined>;
}

export function createMailer(env: Env): Mailer {
  const log = new Logger('Mailer');
  if (env.EMAIL_DISABLED) {
    // Also with SMTP settings left over: EMAIL_DISABLED wins, as in the api.
    log.warn('EMAIL_DISABLED: e-mails are rendered and logged as skipped, not sent');
    return { send: () => Promise.resolve(undefined) };
  }
  if (!env.SMTP_HOST) {
    if (env.APP_ENV === 'prod' || env.APP_ENV === 'staging') {
      throw new Error('SMTP_HOST is required in staging/prod (or EMAIL_DISABLED=true)');
    }
    log.warn('SMTP_HOST not set: e-mails are rendered and logged as skipped, not sent');
    return { send: () => Promise.resolve(undefined) };
  }
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    // 465 = implicit TLS; otherwise STARTTLS, mandatory in staging and production (no plaintext
    // fallback). Development talks to Mailpit without TLS.
    secure: env.SMTP_PORT === 465,
    requireTLS: (env.APP_ENV === 'prod' || env.APP_ENV === 'staging') && env.SMTP_PORT !== 465,
    tls: {
      minVersion: 'TLSv1.2',
      // The path comes from the operator's configuration (env.ts), not from user input
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      ...(env.SMTP_TLS_CA_FILE ? { ca: readFileSync(env.SMTP_TLS_CA_FILE, 'utf8') } : {}),
    },
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? '' } : undefined,
  });
  return {
    async send(mail) {
      try {
        const info = await transport.sendMail({ from: env.EMAIL_FROM, ...mail });
        return info.messageId;
      } catch (err) {
        throw classify(err);
      }
    },
  };
}
