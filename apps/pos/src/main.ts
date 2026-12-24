import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { apiHardening } from '@zero7/service-kit';
import { AppModule } from './app.module.js';
import { env } from './env.js';

// A receipt must name the seller (Swiss VAT law): no placeholder in staging/prod. Checked
// here, not in env.ts: the migration job runs without the seller settings.
if ((env.APP_ENV === 'prod' || env.APP_ENV === 'staging') && !env.STORE_LEGAL_NAME) {
  throw new Error('invalid environment:\nSTORE_LEGAL_NAME is required in staging/prod (receipts)');
}

// Only JSON bodies (no form parser): see apiHardening.
const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
app.enableShutdownHooks();
app.disable('x-powered-by');
app.use(apiHardening());
app.useBodyParser('json', { limit: '256kb' });
await app.listen(env.PORT, '0.0.0.0');
