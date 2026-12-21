import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { env } from './env.js';

// No HTTP API besides health checks: no body parsing at all.
const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
app.enableShutdownHooks();
app.disable('x-powered-by');
await app.listen(env.PORT, '0.0.0.0');
