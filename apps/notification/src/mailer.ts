import { Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { Env } from './env.js';
import type { Mail } from './templates.js';

/** Sends one e-mail; returns the SMTP message id, or undefined if sending is disabled. */
export interface Mailer {
  send(mail: Mail): Promise<string | undefined>;
}

export function createMailer(env: Env): Mailer {
  const log = new Logger('Mailer');
  if (!env.SMTP_HOST) {
    if ((env.APP_ENV === 'prod' || env.APP_ENV === 'staging') && !env.EMAIL_DISABLED) {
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
    tls: { minVersion: 'TLSv1.2' },
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? '' } : undefined,
  });
  return {
    async send(mail) {
      const info = await transport.sendMail({ from: env.EMAIL_FROM, ...mail });
      return info.messageId;
    },
  };
}
