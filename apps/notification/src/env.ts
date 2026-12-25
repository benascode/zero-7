import { loadEnv } from '@zero7/service-kit';
import { z } from 'zod';

export const env = loadEnv({
  DB_NAME: z.string().min(1).default('notification'),
  DB_USERNAME: z.string().min(1).default('notification'),
  /**
   * Without SMTP_HOST mails are only rendered and logged as "skipped": allowed in
   * development, in staging/prod only with EMAIL_DISABLED=true (e.g. CI end-to-end tests).
   */
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  /** CA of a private mail server (the local Mailpit of a .localhost stack); default: public CAs. */
  SMTP_TLS_CA_FILE: z.string().min(1).optional(),
  EMAIL_DISABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  EMAIL_FROM: z.string().min(3).default('zero-7 <noreply@example.ch>'),
  /** Staff address for reorder notices; unset = no reorder mails. */
  REORDER_EMAIL_TO: z.email().optional(),
  /** Delivery log retention (it holds e-mail addresses). */
  DELIVERY_RETENTION_DAYS: z.coerce.number().int().positive().default(180),
});
export type Env = typeof env;
