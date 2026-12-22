import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  createPool,
  HealthController,
  pgDb,
  READINESS_CHECKS,
  STAFF_AUTH_OPTIONS,
  StaffAuthGuard,
  type ReadinessCheck,
  type StaffAuthOptions,
} from '@zero7/service-kit';
import type pg from 'pg';
import { env } from './env.js';
import { commerceCatalog } from './catalog.js';
import { MessagingService } from './messaging.service.js';
import { PosController } from './pos.controller.js';
import { BackgroundJobs } from './background.js';
import { Bexio } from './bexio.js';
import { BookkeepingController } from './bookkeeping.controller.js';
import { BookkeepingService } from './bookkeeping.service.js';
import { PosService } from './pos.service.js';
import { CardPayments } from './card-payments.js';
import { BEXIO, CATALOG, DB, ENV, PAYMENTS, POOL } from './tokens.js';

@Module({
  controllers: [PosController, BookkeepingController, HealthController],
  providers: [
    { provide: ENV, useValue: env },
    { provide: POOL, useFactory: () => createPool(env, 'zero7-pos') },
    { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => pgDb(pool) },
    { provide: CATALOG, useFactory: () => commerceCatalog(env.COMMERCE_ADMIN_API_URL) },
    { provide: PAYMENTS, useFactory: () => new CardPayments(env.STRIPE_SECRET_KEY) },
    {
      provide: BEXIO,
      useFactory: () =>
        env.BEXIO_TOKEN
          ? new Bexio(
              env.BEXIO_TOKEN,
              env.BEXIO_API_URL,
              fetch,
              Bexio.taxCodes(env.BEXIO_TAX_CODES),
            )
          : null,
    },
    PosService,
    BookkeepingService,
    BackgroundJobs,
    MessagingService,
    {
      provide: STAFF_AUTH_OPTIONS,
      useValue: {
        adminApiUrl: env.COMMERCE_ADMIN_API_URL,
        channel: env.COMMERCE_CHANNEL,
      } satisfies StaffAuthOptions,
    },
    // One guard instance: the messaging service invalidates its session cache.
    StaffAuthGuard,
    { provide: APP_GUARD, useExisting: StaffAuthGuard },
    {
      provide: READINESS_CHECKS,
      inject: [POOL, MessagingService],
      useFactory: (pool: pg.Pool, messaging: MessagingService): ReadinessCheck[] => [
        { name: 'database', check: async () => void (await pool.query('SELECT 1')) },
        {
          name: 'event-bus',
          check: async () => {
            if (env.NATS_URL && !messaging.connected()) throw new Error('not connected');
          },
        },
      ],
    },
  ],
})
export class AppModule {}
