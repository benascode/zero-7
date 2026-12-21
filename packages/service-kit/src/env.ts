import { z } from 'zod';

const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((v) => v === 'true');

/** Settings every service shares; a service extends the shape with its own. */
export const baseEnvShape = {
  APP_ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  PORT: z.coerce.number().int().positive().default(3000),

  DB_HOST: z.string().min(1).default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string().min(1),
  DB_USERNAME: z.string().min(1),
  DB_PASSWORD: z.string().min(1),
  DB_SSL: bool('false'),
  DB_SSL_CA_FILE: z.string().optional(),
  // A plain identifier: it also goes into the connection's search_path option.
  DB_SCHEMA: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, 'plain identifier')
    .default('public'),

  NATS_URL: z.string().optional(),
  NATS_USER: z.string().optional(),
  NATS_PASSWORD: z.string().optional(),
  /** CA of the NATS server certificate; set, the connection requires TLS. */
  NATS_TLS_CA_FILE: z.string().optional(),

  /** Admin API of the commerce service, used to check staff sessions. */
  COMMERCE_ADMIN_API_URL: z.url().default('http://localhost:3000/admin-api'),
  /** Channel whose permissions count (Vendure channel code). */
  COMMERCE_CHANNEL: z.string().min(1).default('__default_channel__'),

  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
};

export type BaseEnv = z.output<z.ZodObject<typeof baseEnvShape>>;

/**
 * Validates the environment (fail fast). Empty values count as unset. In
 * staging/prod TLS to the database and the event bus are mandatory.
 */
type Merged<S extends z.ZodRawShape> = Omit<typeof baseEnvShape, keyof S> & S;

export function loadEnv<S extends z.ZodRawShape>(
  extra: S,
  source: NodeJS.ProcessEnv = process.env,
): z.output<z.ZodObject<Merged<S>>> {
  const schema = z.object({ ...baseEnvShape, ...extra }).superRefine((env, ctx) => {
    const e = env as unknown as BaseEnv;
    if (e.APP_ENV !== 'prod' && e.APP_ENV !== 'staging') return;
    if (!e.DB_SSL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_SSL'],
        message: 'TLS to the database is required in staging/prod',
      });
    }
    if (!e.NATS_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['NATS_URL'],
        message: 'NATS_URL is required in staging/prod',
      });
    }
    if (!e.NATS_TLS_CA_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['NATS_TLS_CA_FILE'],
        message: 'TLS to NATS is required in staging/prod',
      });
    }
  });
  const parsed = schema.safeParse(
    Object.fromEntries(Object.entries(source).filter(([, value]) => value !== '')),
  );
  if (!parsed.success) {
    throw new Error(`invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data as z.output<z.ZodObject<Merged<S>>>;
}
