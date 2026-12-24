import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { apiHardening } from '@zero7/service-kit';
import { AppModule } from './app.module.js';
import { env } from './env.js';

// Only JSON bodies (no form parser): see apiHardening.
const app = await NestFactory.create<NestExpressApplication>(AppModule, {
  bodyParser: false,
});
app.enableShutdownHooks();
app.disable('x-powered-by');
app.use(apiHardening());
app.useBodyParser('json', { limit: '256kb' });
await app.listen(env.PORT, '0.0.0.0');
