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
  /** Card and TWINT through Stripe (test keys sk_test_: simulated reader); unset: external terminal. */
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_(test|live)_\w+$/)
    .optional(),
  /** Stripe Terminal location of the readers (tml_…); test mode creates one if unset. */
  STRIPE_TERMINAL_LOCATION: z
    .string()
    .regex(/^tml_\w+$/)
    .optional(),
  /** Address of the till (TWINT returns there after paying on the same device). */
  POS_PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** bexio access token (Personal Access Token or OAuth): closed sessions are booked there. */
  BEXIO_TOKEN: z.string().min(20).optional(),
  BEXIO_API_URL: z.url({ protocol: /^https$/ }).default('https://api.bexio.com'),
  /** Accounts the closing of a session is booked to (Swiss SME chart; check with your books). */
  BOOKKEEPING_ACCOUNT_CASH: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('1000'),
  BOOKKEEPING_ACCOUNT_CARD: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('1090'),
  BOOKKEEPING_ACCOUNT_TWINT: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('1090'),
  BOOKKEEPING_ACCOUNT_REVENUE: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('3200'),
  BOOKKEEPING_ACCOUNT_ROUNDING: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('3800'),
  BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('3800'),
  /** Card/TWINT refunds Stripe refused: owed to the customer. */
  BOOKKEEPING_ACCOUNT_REFUNDS_DUE: z
    .string()
    .regex(/^\d{3,8}$/)
    .default('2000'),
  /**
   * bexio sales tax per VAT rate when several share a rate (e.g. 0 %): "810=UN81,260=UR26"
   * (rate in basis points = bexio tax code). Unset: the one active sales tax of each rate.
   */
  BEXIO_TAX_CODES: z
    .string()
    .max(500)
    .refine((v) => v.split(',').every((pair) => /^\d{1,4}=[\w.-]{1,20}$/.test(pair)), {
      message: 'rate=code pairs separated by commas',
    })
    .optional(),
});
export type Env = typeof env;
