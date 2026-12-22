import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { NatsConnection } from '@nats-io/nats-core';
import { connectNats, consume, handleOnce } from '@zero7/messaging';
import type { Db } from '@zero7/service-kit';
import type { Env } from './env.js';
import { NotificationService } from './notification.service.js';
import { DB, ENV } from './tokens.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Event consumers of the notification service (it publishes no events). */
@Injectable()
export class MessagingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Messaging');
  private nc: NatsConnection | undefined;
  private consumers: { stop: () => Promise<void> }[] = [];
  private pruneTimer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly notifications: NotificationService,
  ) {}

  /** Liveness of the event bus for /health/ready. */
  connected(): boolean {
    return this.nc !== undefined && !this.nc.isClosed();
  }

  async onApplicationBootstrap(): Promise<void> {
    const prune = () =>
      this.db
        .transaction((tx) => this.notifications.prune(tx))
        .catch((err: unknown) => this.log.warn(`prune failed: ${String(err)}`));
    void prune();
    this.pruneTimer = setInterval(() => void prune(), DAY_MS);
    this.pruneTimer.unref();

    if (!this.env.NATS_URL) {
      this.log.warn('NATS_URL not set: no events are received');
      return;
    }
    this.nc = await connectNats({
      servers: this.env.NATS_URL,
      user: this.env.NATS_USER,
      pass: this.env.NATS_PASSWORD,
      name: 'zero7-notification',
      tlsCaFile: this.env.NATS_TLS_CA_FILE,
    });
    const warn = (message: string, meta?: Record<string, unknown>) =>
      this.log.warn(`${message} ${JSON.stringify(meta ?? {})}`);
    const handle = async (event: Parameters<NotificationService['deliver']>[1]) => {
      await handleOnce(
        this.db,
        'notification',
        event,
        (tx, e) => this.notifications.deliver(tx, e),
        this.env.DB_SCHEMA,
      );
    };
    this.consumers.push(
      await consume({
        nc: this.nc,
        stream: 'COMMERCE',
        durable: 'notification-orders',
        types: ['commerce.order.placed'],
        handle,
        logger: { warn },
      }),
      await consume({
        nc: this.nc,
        stream: 'INVENTORY',
        durable: 'notification-reorder',
        types: ['inventory.reorder.required'],
        handle,
        logger: { warn },
      }),
      await consume({
        nc: this.nc,
        stream: 'POS',
        durable: 'notification-receipts',
        types: ['pos.receipt.emailed'],
        handle,
        logger: { warn },
      }),
    );
    this.log.log('event consumers started');
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.pruneTimer);
    await Promise.all(this.consumers.map((c) => c.stop()));
    await this.nc?.drain();
  }
}
