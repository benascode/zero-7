import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { NatsConnection } from '@nats-io/nats-core';
import { streamFor, type EventType } from '@zero7/contracts';
import { connectNats, ensureStreams, jetStreamPublisher, OutboxRelay } from '@zero7/messaging';
import { StaffAuthGuard, type Db } from '@zero7/service-kit';
import type { Env } from './env.js';
import { DB, ENV } from './tokens.js';

const STAFF_CHANGED: EventType = 'commerce.staff.changed';

/** Outbox relay of the pos service; it only listens for staff changes. */
@Injectable()
export class MessagingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Messaging');
  private nc: NatsConnection | undefined;
  private relay: OutboxRelay | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly staffAuth: StaffAuthGuard,
  ) {}

  /** Liveness of the event bus for /health/ready. */
  connected(): boolean {
    return this.nc !== undefined && !this.nc.isClosed();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.NATS_URL) {
      this.log.warn('NATS_URL not set: receipts stay in the outbox');
      return;
    }
    this.nc = await connectNats({
      servers: this.env.NATS_URL,
      user: this.env.NATS_USER,
      pass: this.env.NATS_PASSWORD,
      name: 'zero7-pos',
      tlsCaFile: this.env.NATS_TLS_CA_FILE,
    });
    await ensureStreams(this.nc, [streamFor('pos')]);
    // Every replica drops its cached staff sessions on a sign-out or permission change
    // (plain subscription, not a durable consumer: each replica needs every message).
    this.nc.subscribe(STAFF_CHANGED, { callback: () => this.staffAuth.invalidate() });
    this.relay = new OutboxRelay({
      db: this.db,
      publish: jetStreamPublisher(this.nc),
      schema: this.env.DB_SCHEMA,
      logger: {
        warn: (message, meta) => this.log.warn(`${message} ${JSON.stringify(meta ?? {})}`),
      },
    });
    this.relay.start();
    this.log.log('event relay started');
  }

  async onApplicationShutdown(): Promise<void> {
    await this.relay?.stop();
    await this.nc?.drain();
  }
}
