import { Module } from '@nestjs/common';
import {
  createPool,
  HealthController,
  pgDb,
  READINESS_CHECKS,
  type ReadinessCheck,
} from '@zero7/service-kit';
import type pg from 'pg';
import { env } from './env.js';
import { createMailer } from './mailer.js';
import { MessagingService } from './messaging.service.js';
import { NotificationService } from './notification.service.js';
import { DB, ENV, MAILER, POOL } from './tokens.js';

/** No public API: the service only consumes events; HTTP serves the health probes. */
@Module({
  controllers: [HealthController],
  providers: [
    { provide: ENV, useValue: env },
    { provide: POOL, useFactory: () => createPool(env, 'zero7-notification') },
    { provide: DB, inject: [POOL], useFactory: (pool: pg.Pool) => pgDb(pool) },
    { provide: MAILER, useFactory: () => createMailer(env) },
    NotificationService,
    MessagingService,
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
