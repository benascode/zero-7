import { loadEnv } from '@zero7/service-kit';
import { z } from 'zod';

export const env = loadEnv({
  DB_NAME: z.string().min(1).default('pos'),
  DB_USERNAME: z.string().min(1).default('pos'),
  /** Discount cashiers may give without store management rights (percent of the amount). */
  POS_DISCOUNT_LIMIT_PERCENT: z.coerce.number().min(0).max(100).default(10),
});
export type Env = typeof env;
