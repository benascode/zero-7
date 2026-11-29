import 'dotenv/config';
import { z } from 'zod';

/**
 * Alle Umgebungsvariablen werden beim Start validiert (fail fast).
 * In Produktion kommen Secrets ausschliesslich aus Azure Key Vault
 * (als Container-App-Secrets referenziert), nie aus dem Repository.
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
    DB_SCHEMA: z.string().min(1).default('public'),
    // CA-Zertifikat des DB-Servers (PEM), nötig für Cloud SQL, RDS, CloudNativePG.
    // Leer = System-CAs (reicht z. B. für Azure Database for PostgreSQL).
    DB_SSL_CA_FILE: z.string().optional(),

    REDIS_HOST: z.string().optional(),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),
    REDIS_PASSWORD: z.string().optional(),
    REDIS_TLS: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),

    COOKIE_SECRET: z.string().min(32, 'COOKIE_SECRET muss mindestens 32 Zeichen lang sein'),
    SUPERADMIN_USERNAME: z.string().min(3),
    SUPERADMIN_PASSWORD: z
      .string()
      .min(12, 'SUPERADMIN_PASSWORD muss mindestens 12 Zeichen lang sein'),

    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean),
      ),

    // Beim Start ausstehende Migrationen ausführen. In Kubernetes 'false': dort läuft
    // vorher ein eigener Migrations-Job, damit mehrere Replikas nicht gleichzeitig migrieren.
    RUN_MIGRATIONS_ON_START: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    // Produktbilder: 'local' (Dateisystem, nur Entwicklung) oder 's3' (S3-kompatibel:
    // AWS S3, Google Cloud Storage per HMAC, MinIO, Ceph, Cloudflare R2 …)
    ASSET_STORAGE: z.enum(['local', 's3']).default('local'),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_ENDPOINT: z.url().optional(),
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Leer lassen = Standard-Credential-Kette (z. B. IAM-Rolle per Workload Identity)
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),

    // OpenTelemetry: gesetzt = Traces/Logs per OTLP exportieren (siehe instrumentation.ts)
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),

    PUBLIC_API_URL: z.url().default('http://localhost:3000'),
    SHOP_URL: z.url().default('http://localhost:3001'),
    ASSET_URL_PREFIX: z.url().optional(),

    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    EMAIL_FROM: z.string().default('"zero-7" <noreply@zero-7.ch>'),
  })
  .superRefine((env, ctx) => {
    if (env.ASSET_STORAGE === 's3' && !env.S3_BUCKET) {
      ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'S3_BUCKET fehlt' });
    }
    const isProdLike = env.APP_ENV === 'prod' || env.APP_ENV === 'staging';
    if (!isProdLike) return;
    if (!env.DB_SSL) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_SSL'],
        message: 'In staging/prod ist TLS zur Datenbank Pflicht',
      });
    }
    if (env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'In staging/prod müssen erlaubte Origins gesetzt sein',
      });
    }
    if (env.SUPERADMIN_PASSWORD === 'superadmin') {
      ctx.addIssue({
        code: 'custom',
        path: ['SUPERADMIN_PASSWORD'],
        message: 'Standardpasswort ist in staging/prod verboten',
      });
    }
    if (env.ASSET_STORAGE !== 's3') {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSET_STORAGE'],
        message: 'In staging/prod muss ASSET_STORAGE=s3 sein (Container sind kurzlebig)',
      });
    }
    if (!env.ASSET_URL_PREFIX) {
      ctx.addIssue({
        code: 'custom',
        path: ['ASSET_URL_PREFIX'],
        message: 'In staging/prod muss ASSET_URL_PREFIX gesetzt sein',
      });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Umgebungsvariablen:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export const IS_DEV = env.APP_ENV === 'dev' || env.APP_ENV === 'test';
