import { AssetServerPlugin } from '@vendure/asset-server-plugin';
import {
  DefaultJobQueuePlugin,
  DefaultProductVariantPriceUpdateStrategy,
  DefaultSchedulerPlugin,
  DefaultSearchPlugin,
  dummyPaymentHandler,
  LanguageCode,
  type VendureConfig,
} from '@vendure/core';
import { DashboardPlugin } from '@vendure/dashboard/plugin';
import { defaultEmailHandlers, EmailPlugin, FileBasedTemplateLoader } from '@vendure/email-plugin';
import { GraphiqlPlugin } from '@vendure/graphiql-plugin';
import { TelemetryPlugin } from '@vendure/telemetry-plugin';
import { BullMQJobQueuePlugin } from '@vendure/job-queue-plugin/package/bullmq';
import { readFileSync } from 'fs';
import path from 'path';
import { s3AssetStorage } from './asset-storage';
import { env, IS_DEV } from './env';
import { Zero7CorePlugin } from './plugins/zero7-core/zero7-core.plugin';
import { Zero7InventoryPlugin } from './plugins/zero7-inventory/zero7-inventory.plugin';

const serverPort = env.PORT ?? env.VENDURE_SERVER_PORT;

/** Job Queue: Redis/BullMQ, sobald REDIS_HOST gesetzt ist, sonst Datenbank (lokal, MVP). */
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
    // Hinter Azure Front Door / Container Apps Ingress genau ein Proxy-Hop
    trustProxy: IS_DEV ? false : 1,
    cors: {
      origin: IS_DEV ? true : env.CORS_ORIGINS,
      credentials: true,
    },
    // Schutz vor (Login-)CSRF: nur Anfragen, die einen CORS-Preflight auslösen (JSON) oder
    // den Header `Apollo-Require-Preflight` tragen. Gilt auch für Datei-Uploads und GET-Abfragen.
    csrfPrevention: true,
    // Introspection und Debug-Infos nur lokal
    introspection: IS_DEV,
    adminApiPlayground: false,
    shopApiPlayground: false,
    adminApiDebug: IS_DEV,
    shopApiDebug: IS_DEV,
  },
  catalogOptions: {
    // Ein Preis für Laden und Onlineshop (ADR-0007): Änderungen gelten in beiden Kanälen
    productVariantPriceUpdateStrategy: new DefaultProductVariantPriceUpdateStrategy({
      syncPricesAcrossChannels: true,
    }),
  },
  authOptions: {
    tokenMethod: ['bearer', 'cookie'],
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
    ssl: env.DB_SSL
      ? {
          rejectUnauthorized: true,
          // Pfad stammt aus der Betreiber-Konfiguration (env.ts), nicht aus Benutzereingaben
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          ...(env.DB_SSL_CA_FILE ? { ca: readFileSync(env.DB_SSL_CA_FILE, 'utf8') } : {}),
        }
      : false,
    // Schemaänderungen ausschliesslich über versionierte Migrationen (ADR-0003)
    synchronize: false,
    migrations: [path.join(__dirname, './migrations/*.+(js|ts)')],
    logging: false,
  },
  defaultLanguageCode: LanguageCode.de,
  paymentOptions: {
    // Phase 1: Dummy-Handler. Stripe (Testmodus) folgt mit dem Kassen-/Checkout-Modul.
    paymentMethodHandlers: [dummyPaymentHandler],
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
      ...(IS_DEV || !env.SMTP_HOST
        ? {
            devMode: true as const,
            outputPath: path.join(__dirname, '../static/email/test-emails'),
            route: 'mailbox',
          }
        : {
            transport: {
              type: 'smtp' as const,
              host: env.SMTP_HOST,
              port: env.SMTP_PORT,
              secure: env.SMTP_PORT === 465,
              auth: { user: env.SMTP_USER ?? '', pass: env.SMTP_PASSWORD ?? '' },
            },
          }),
      handlers: defaultEmailHandlers,
      templateLoader: new FileBasedTemplateLoader(
        path.join(__dirname, '../static/email/templates'),
      ),
      globalTemplateVars: {
        fromAddress: env.EMAIL_FROM,
        verifyEmailAddressUrl: `${env.SHOP_URL}/konto/verifizieren`,
        passwordResetUrl: `${env.SHOP_URL}/konto/passwort-zuruecksetzen`,
        changeEmailAddressUrl: `${env.SHOP_URL}/konto/email-bestaetigen`,
        adminPasswordResetUrl: `${env.PUBLIC_API_URL}/dashboard/reset-password`,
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
  ],
};
