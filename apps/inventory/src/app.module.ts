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
import { InventoryController } from './inventory.controller.js';
import { InventoryService } from './inventory.service.js';
import { MessagingService } from './messaging.service.js';
import { StocktakeController } from './stocktake.controller.js';
import { StocktakeService } from './stocktake.service.js';
import { DB, ENV, POOL } from './tokens.js';

@Module({
  controllers: [InventoryController, StocktakeController, HealthController],
  providers: [
    { provide: ENV, useValue: env },
    { provide: POOL, useFactory: () => createPool(env, 'zero7-inventory') },
    { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => pgDb(pool) },
    InventoryService,
    StocktakeService,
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
        {
          name: 'database',
          check: async () => void (await pool.query('SELECT 1')),
        },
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
