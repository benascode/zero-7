import { loadEnv } from '@zero7/service-kit';
import { z } from 'zod';

export const env = loadEnv({
  DB_NAME: z.string().min(1).default('inventory'),
  DB_USERNAME: z.string().min(1).default('inventory'),
  /** Stock location online orders are taken from (specification phase 2, E11). */
  ONLINE_SALES_LOCATION: z.enum(['shop', 'storeroom']).default('storeroom'),
});
export type Env = typeof env;
