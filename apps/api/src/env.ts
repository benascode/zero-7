import 'dotenv/config';
import { z } from 'zod';

/**
 * All environment variables are validated at start (fail fast). In production, secrets come
 * from the platform's vault (External Secrets) or the private compose settings file, never from
 * the repository.
 */
const schema = z
  .object({
    APP_ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
    PORT: z.coerce.number().int().positive().optional(),
    VENDURE_SERVER_PORT: z.coerce.number().int().positive().default(3000),

    DB_HOST: z.string().min(1).default('localhost'),
    DB_PORT: z.coerce.number().int().positive().default(5432),
    DB_NAME: z.string().min(1).default('zero7'),
    DB_USERNAME: z.string().min(1).default('zero7'),
    DB_PASSWORD: z.string().min(1),
    DB_SSL: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // A plain identifier: it also goes into the connection's search_path option.
    DB_SCHEMA: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/, 'plain identifier')
      .default('public'),
    // CA certificate of the database server (PEM), needed for Cloud SQL, RDS, CloudNativePG.
    // Empty = system CAs (enough for Azure Database for PostgreSQL, for example).
    DB_SSL_CA_FILE: z.string().optional(),

    REDIS_HOST: z.string().optional(),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),
    REDIS_PASSWORD: z.string().optional(),
    REDIS_TLS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    COOKIE_SECRET: z.string().min(32, 'COOKIE_SECRET must be at least 32 characters long'),
    SUPERADMIN_USERNAME: z.string().min(3),
    SUPERADMIN_PASSWORD: z
      .string()
      .min(12, 'SUPERADMIN_PASSWORD must be at least 12 characters long'),

    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      ),

    // Run pending migrations at start. 'false' in Kubernetes and compose: a separate migration
    // job runs first, so several replicas never migrate at the same time.
    RUN_MIGRATIONS_ON_START: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // Product images: 'local' (file system, development only) or 's3' (S3-compatible:
    // AWS S3, Google Cloud Storage through HMAC, SeaweedFS, Ceph, Cloudflare R2 …)
    ASSET_STORAGE: z.enum(['local', 's3']).default('local'),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_ENDPOINT: z.url().optional(),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Leave empty = default credential chain (e.g. an IAM role through workload identity)
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),

    // OpenTelemetry: set = export traces/logs through OTLP (see instrumentation.ts)
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),

    PUBLIC_API_URL: z.url().default('http://localhost:3000'),
    SHOP_URL: z.url().default('http://localhost:3001'),
    ASSET_URL_PREFIX: z.url().optional(),

    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    // Explicit opt-out for prod-like environments without mail (e.g. CI end-to-end tests).
    EMAIL_DISABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    EMAIL_FROM: z.string().default('"zero-7" <noreply@zero-7.ch>'),

    // Event bus (ADR-0008): comma-separated nats:// URLs. Unset = events stay in the
    // outbox table until NATS is configured (development without NATS).
    NATS_URL: z.string().optional(),
    NATS_USER: z.string().optional(),
    NATS_PASSWORD: z.string().optional(),
    /** CA of the NATS server certificate; set, the connection requires TLS. */
    NATS_TLS_CA_FILE: z.string().optional(),
    // Vendure stock locations that mirror the inventory service's locations.
    STOCK_LOCATION_SHOP: z.string().min(1).default('Laden'),
    STOCK_LOCATION_STOREROOM: z.string().min(1).default('Lager'),

    // Online payment through Stripe (cards, TWINT, Apple/Google Pay). Test keys (sk_test_…)
    // take no real money: the demo setup. Unset = no Stripe payment method in the shop.
    STRIPE_SECRET_KEY: z
      .string()
      .regex(/^(sk|rk)_(test|live)_\w+$/, 'expects a Stripe secret or restricted key')
      .optional(),
    // Signing secret of the webhook endpoint /payments/stripe (whsec_…).
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .regex(/^whsec_\w+$/)
      .optional(),
    // Demo payment without a provider (Vendure's dummy handler): orders are paid at once.
    PAYMENT_DEMO: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    if (env.ASSET_STORAGE === 's3' && !env.S3_BUCKET) {
      ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'S3_BUCKET is missing' });
    }
    if (env.PAYMENT_DEMO && env.STRIPE_SECRET_KEY?.includes('_live_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_DEMO'],
        message: 'The demo payment would hand out goods for free next to live Stripe payments',
      });
    }
    const isProdLike = env.APP_ENV === 'prod' || env.APP_ENV === 'staging';
    if (!isProdLike) return;
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['STRIPE_WEBHOOK_SECRET'],
        message: 'Stripe needs its webhook in staging/prod (payments finished outside the browser)',
      });
    }
    if (!env.DB_SSL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_SSL'],
        message: 'TLS to the database is required in staging/prod',
      });
    }
    if (env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'Allowed origins must be set in staging/prod',
      });
    }
    if (env.SUPERADMIN_PASSWORD === 'superadmin') {
      ctx.addIssue({
        code: 'custom',
        path: ['SUPERADMIN_PASSWORD'],
        message: 'The default password is not allowed in staging/prod',
      });
    }
    if (!env.SMTP_HOST && !env.EMAIL_DISABLED) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required in staging/prod (or EMAIL_DISABLED=true)',
      });
    }
    if (env.ASSET_STORAGE !== 's3') {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSET_STORAGE'],
        message: 'ASSET_STORAGE must be s3 in staging/prod (containers are ephemeral)',
      });
    }
    if (!env.NATS_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['NATS_URL'],
        message: 'NATS_URL is required in staging/prod (ADR-0008)',
      });
    }
    if (!env.NATS_TLS_CA_FILE) {
      ctx.addIssue({
        code: 'custom',
        path: ['NATS_TLS_CA_FILE'],
        message: 'TLS to NATS is required in staging/prod',
      });
    }
    if (!env.ASSET_URL_PREFIX) {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSET_URL_PREFIX'],
        message: 'ASSET_URL_PREFIX must be set in staging/prod',
      });
    }
  });

// Empty values count as unset, so templates like `SMTP_HOST=` do not fail validation.
const parsed = schema.safeParse(
  Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== '')),
);
if (!parsed.success) {
  console.error('Invalid environment variables:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export const IS_DEV = env.APP_ENV === 'dev' || env.APP_ENV === 'test';
