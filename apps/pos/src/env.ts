import { loadEnv } from '@zero7/service-kit';
import { z } from 'zod';

export const env = loadEnv({
  DB_NAME: z.string().min(1).default('pos'),
  DB_USERNAME: z.string().min(1).default('pos'),
});
export type Env = typeof env;
