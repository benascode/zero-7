import { loadEnv } from '@zero7/service-kit';
import { SWISS_UID } from '@zero7/shared';
import { z } from 'zod';

export const env = loadEnv({
  DB_NAME: z.string().min(1).default('pos'),
  DB_USERNAME: z.string().min(1).default('pos'),
  /** Discount cashiers may give without store management rights (percent of the amount). */
  POS_DISCOUNT_LIMIT_PERCENT: z.coerce.number().min(0).max(100).default(10),
  /** Seller on receipts (Swiss VAT law: name, address and UID with "MWST"). */
  STORE_LEGAL_NAME: z.string().trim().min(1).max(200).optional(),
  STORE_ADDRESS: z.string().max(300).optional(),
  /** With MWST/TVA/IVA: registered for VAT, receipts show VAT; without: no VAT shown. */
  STORE_UID: z.string().regex(SWISS_UID).optional(),
  STORE_PHONE: z
    .string()
    .regex(/^\+?[0-9 ()-]{6,30}$/)
    .optional(),
  STORE_EMAIL: z.email().optional(),
});
export type Env = typeof env;
