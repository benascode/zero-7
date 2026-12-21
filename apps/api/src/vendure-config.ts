import { AssetServerPlugin } from '@vendure/asset-server-plugin';
import {
  DefaultJobQueuePlugin,
  DefaultOrderByCodeAccessStrategy,
  DefaultProductVariantPriceUpdateStrategy,
  DefaultSchedulerPlugin,
  DefaultSearchPlugin,
  LanguageCode,
  NoopSessionCacheStrategy,
  type VendureConfig,
} from '@vendure/core';
import { DashboardPlugin } from '@vendure/dashboard/plugin';
import {
  defaultEmailHandlers,
  EmailPlugin,
  FileBasedTemplateLoader,
  orderConfirmationHandler,
} from '@vendure/email-plugin';
import { GraphiqlPlugin } from '@vendure/graphiql-plugin';
import { TelemetryPlugin } from '@vendure/telemetry-plugin';
import { BullMQJobQueuePlugin } from '@vendure/job-queue-plugin/package/bullmq';
import { readFileSync } from 'fs';
import path from 'path';
import { s3AssetStorage } from './asset-storage';
import { env, IS_DEV } from './env';
import { CappedStockLocationStrategy } from './plugins/zero7-core/stock-location-strategy';
import { Zero7CorePlugin } from './plugins/zero7-core/zero7-core.plugin';
import { Zero7EventsPlugin } from './plugins/zero7-events/zero7-events.plugin';
import { Zero7InventoryPlugin } from './plugins/zero7-inventory/zero7-inventory.plugin';
import { Zero7PaymentsPlugin } from './plugins/zero7-payments/zero7-payments.plugin';
import { demoPaymentHandler } from './plugins/zero7-payments/demo-handler';

const serverPort = env.PORT ?? env.VENDURE_SERVER_PORT;

/** Job queue: Redis/BullMQ when REDIS_HOST is set, else the database (local development). */
function jobQueuePlugin() {
  if (env.REDIS_HOST) {
    return BullMQJobQueuePlugin.init({
      connection: {
        host: env.REDIS_HOST,
        port: env.REDIS_PORT,
        password: env.REDIS_PASSWORD,
        tls: env.REDIS_TLS ? {} : undefined,
        maxRetriesPerRequest: null,
      },
    });
  }
  return DefaultJobQueuePlugin.init({ useDatabaseForBuffer: true });
}

export const config: VendureConfig = {
  apiOptions: {
    port: serverPort,
    adminApiPath: 'admin-api',
    shopApiPath: 'shop-api',
    // Exactly one proxy hop (ingress controller, OpenShift router or Caddy)
    trustProxy: IS_DEV ? false : 1,
    cors: {
      origin: IS_DEV ? true : env.CORS_ORIGINS,
      credentials: true,
    },
    // Protection against (login) CSRF: only requests that trigger a CORS preflight (JSON) or
    // carry the header `Apollo-Require-Preflight`. Also applies to file uploads and GET queries.
    csrfPrevention: true,
    // Introspection and debug details only locally
    introspection: IS_DEV,
    adminApiPlayground: false,
    shopApiPlayground: false,
    adminApiDebug: IS_DEV,
    shopApiDebug: IS_DEV,
  },
  catalogOptions: {
    // One price for store and online shop (ADR-0007): changes apply in both channels
    productVariantPriceUpdateStrategy: new DefaultProductVariantPriceUpdateStrategy({
      syncPricesAcrossChannels: true,
    }),
    // Works around an over-allocation in Vendure's default strategy (see the class).
    stockLocationStrategy: new CappedStockLocationStrategy(),
  },
  authOptions: {
    tokenMethod: ['bearer', 'cookie'],
    // Sessions are read from the database: the default cache lives in each process, so
    // with several API replicas a logout would not reach the others for minutes.
    sessionCacheStrategy: new NoopSessionCacheStrategy(),
    requireVerification: true,
    superadminCredentials: {
      identifier: env.SUPERADMIN_USERNAME,
      password: env.SUPERADMIN_PASSWORD,
    },
    cookieOptions: {
      secret: env.COOKIE_SECRET,
      httpOnly: true,
      secure: !IS_DEV,
      sameSite: 'lax',
    },
  },
  dbConnectionOptions: {
    type: 'postgres',
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    username: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    schema: env.DB_SCHEMA,
    // Unqualified names (older generated migrations, raw SQL) resolve in DB_SCHEMA too.
    extra: { options: `-c search_path="${env.DB_SCHEMA.replaceAll('"', '""')}"` },
    ssl: env.DB_SSL
      ? {
          rejectUnauthorized: true,
          // The path comes from the operator's configuration (env.ts), not from user input
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          ...(env.DB_SSL_CA_FILE ? { ca: readFileSync(env.DB_SSL_CA_FILE, 'utf8') } : {}),
        }
      : false,
    // Schema changes only through versioned migrations (ADR-0003)
    synchronize: false,
    migrations: [path.join(__dirname, './migrations/*.+(js|ts)')],
    logging: false,
  },
  defaultLanguageCode: LanguageCode.de,
  orderOptions: {
    // Guests may read a placed order by its code only shortly after placing it (Vendure: 2 h);
    // the shop shows it only to the browser that placed it.
    orderByCodeAccessStrategy: new DefaultOrderByCodeAccessStrategy('30m'),
  },
  paymentOptions: {
    // Demo payment (settles only with PAYMENT_DEMO); Stripe is added by Zero7PaymentsPlugin.
    paymentMethodHandlers: [demoPaymentHandler],
  },
  customFields: {},
  plugins: [
    ...(IS_DEV ? [GraphiqlPlugin.init()] : []),
    AssetServerPlugin.init({
      route: 'assets',
      assetUploadDir: path.join(__dirname, '../static/assets'),
      assetUrlPrefix: IS_DEV ? undefined : env.ASSET_URL_PREFIX,
      ...(env.ASSET_STORAGE === 's3' ? { storageStrategyFactory: s3AssetStorage() } : {}),
    }),
    DefaultSchedulerPlugin.init(),
    jobQueuePlugin(),
    DefaultSearchPlugin.init({ bufferUpdates: false, indexStockStatus: true }),
    EmailPlugin.init({
      // The mailbox route (dev mode) exists only in development; prod-like environments
      // need SMTP or an explicit EMAIL_DISABLED (env.ts).
      ...(IS_DEV
        ? {
            devMode: true as const,
            outputPath: path.join(__dirname, '../static/email/test-emails'),
            route: 'mailbox',
          }
        : !env.SMTP_HOST
          ? { transport: { type: 'none' as const } }
          : {
              transport: {
                type: 'smtp' as const,
                host: env.SMTP_HOST,
                port: env.SMTP_PORT,
                // 465 = implicit TLS, otherwise STARTTLS is mandatory (no plaintext fallback).
                secure: env.SMTP_PORT === 465,
                requireTLS: env.SMTP_PORT !== 465,
                tls: { minVersion: 'TLSv1.2' },
                auth: { user: env.SMTP_USER ?? '', pass: env.SMTP_PASSWORD ?? '' },
              },
            }),
      // Account mails (verification, password reset, address change) stay here: their
      // one-time tokens must not be stored in the event stream. Order confirmations are
      // sent by the notification service from commerce.order.placed (ADR-0008).
      handlers: defaultEmailHandlers.filter((h) => h !== orderConfirmationHandler),
      templateLoader: new FileBasedTemplateLoader(
        path.join(__dirname, '../static/email/templates'),
      ),
      globalTemplateVars: {
        fromAddress: env.EMAIL_FROM,
        verifyEmailAddressUrl: `${env.SHOP_URL}/konto/verifizieren`,
        passwordResetUrl: `${env.SHOP_URL}/konto/passwort-zuruecksetzen`,
        changeEmailAddressUrl: `${env.SHOP_URL}/konto/email-bestaetigen`,
        adminPasswordResetUrl: `${env.PUBLIC_API_URL}/dashboard/reset-password`,
        adminInviteUrl: `${env.PUBLIC_API_URL}/dashboard/accept-invite`,
      },
    }),
    DashboardPlugin.init({
      route: 'dashboard',
      appDir: IS_DEV
        ? path.join(__dirname, '../dist/dashboard')
        : path.join(__dirname, 'dashboard'),
    }),
    ...(env.OTEL_EXPORTER_OTLP_ENDPOINT ? [TelemetryPlugin.init({})] : []),
    Zero7CorePlugin,
    Zero7InventoryPlugin,
    Zero7EventsPlugin,
    Zero7PaymentsPlugin,
  ],
};
