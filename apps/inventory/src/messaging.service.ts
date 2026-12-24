import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { NatsConnection } from '@nats-io/nats-core';
import { streamFor, type EventType } from '@zero7/contracts';
import {
  connectNats,
  consume,
  ensureStreams,
  handleOnce,
  jetStreamPublisher,
  OutboxRelay,
} from '@zero7/messaging';
import { StaffAuthGuard, type Db } from '@zero7/service-kit';
import type { Env } from './env.js';
import {
  type CancelledLine,
  deferCancellation,
  movementsFor,
  SALE_MAX_WAIT_MS,
  saleMissing,
} from './event-handlers.js';
import { InventoryService } from './inventory.service.js';
import { DB, ENV } from './tokens.js';

const STAFF_CHANGED: EventType = 'commerce.staff.changed';

/** Outbox relay and event consumers of the inventory service. */
@Injectable()
export class MessagingService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Messaging');
  private nc: NatsConnection | undefined;
  private relay: OutboxRelay | undefined;
  private consumers: { stop: () => Promise<void> }[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly staffAuth: StaffAuthGuard,
    private readonly inventory: InventoryService,
  ) {}

  /** Liveness of the event bus for /health/ready. */
  connected(): boolean {
    return this.nc !== undefined && !this.nc.isClosed();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.env.NATS_URL) {
      this.log.warn('NATS_URL not set: no events are sent or received');
      return;
    }
    this.nc = await connectNats({
      servers: this.env.NATS_URL,
      user: this.env.NATS_USER,
      pass: this.env.NATS_PASSWORD,
      name: 'zero7-inventory',
      tlsCaFile: this.env.NATS_TLS_CA_FILE,
    });
    await ensureStreams(this.nc, [streamFor('inventory')]);
    // Every replica drops its cached staff sessions on a sign-out or permission change
    // (plain subscription, not a durable consumer: each replica needs every message).
    this.nc.subscribe(STAFF_CHANGED, {
      callback: () => this.staffAuth.invalidate(),
    });
    const warn = (message: string, meta?: Record<string, unknown>) =>
      this.log.warn(`${message} ${JSON.stringify(meta ?? {})}`);
    this.relay = new OutboxRelay({
      db: this.db,
      publish: jetStreamPublisher(this.nc),
      schema: this.env.DB_SCHEMA,
      logger: { warn },
    });
    this.relay.start();

    const handle = async (event: Parameters<typeof movementsFor>[0]) => {
      await handleOnce(
        this.db,
        'inventory',
        event,
        async (tx, e) => {
          const orderCode = (e.data as { orderCode?: string }).orderCode;
          if (orderCode !== undefined) {
            // Events of one order one after the other, also across replicas and redeliveries.
            await tx.query(`SELECT pg_advisory_xact_lock(hashtext('order:' || $1))`, [orderCode]);
          }
          // Cancellations go back where the order's sale was booked.
          const sold =
            e.type === 'commerce.order.cancelled'
              ? await this.inventory.soldFor(tx, orderCode!)
              : undefined;
          if (
            sold &&
            saleMissing(e.data as { lines: CancelledLine[] }, sold) &&
            deferCancellation(
              e.occurredAt,
              new Date(),
              (e.data as { placedAt?: string }).placedAt,
              await this.inventory.cutover(tx),
            )
          ) {
            // A sale of the cancelled units is not booked yet (its event is late): try again later.
            throw new Error(`cancellation of ${orderCode} before its sale; retrying`);
          }
          // Refunds have their own durable, so they can overtake their sale: wait for it,
          // a refund booked first would value the units at the wrong average cost.
          if (e.type === 'pos.receipt.refunded') {
            const d = e.data as { originalReceiptNumber: string; lines: CancelledLine[] };
            await tx.query(`SELECT pg_advisory_xact_lock(hashtext('receipt:' || $1))`, [
              d.originalReceiptNumber,
            ]);
            if (
              saleMissing(d, await this.inventory.soldFor(tx, d.originalReceiptNumber)) &&
              Date.now() - Date.parse(e.occurredAt) < SALE_MAX_WAIT_MS
            ) {
              throw new Error(`refund of ${d.originalReceiptNumber} before its sale; retrying`);
            }
          }
          if (e.type === 'pos.receipt.completed') {
            await tx.query(`SELECT pg_advisory_xact_lock(hashtext('receipt:' || $1))`, [
              (e.data as { receiptNumber: string }).receiptNumber,
            ]);
          }
          const movements = movementsFor(e, this.env.ONLINE_SALES_LOCATION, sold);
          if (movements.length > 0) await this.inventory.bookIn(tx, movements, null);
        },
        this.env.DB_SCHEMA,
      );
    };
    this.consumers.push(
      await consume({
        nc: this.nc,
        stream: 'COMMERCE',
        durable: 'inventory-orders',
        types: ['commerce.order.placed', 'commerce.order.modified', 'commerce.order.cancelled'],
        handle,
        logger: { warn },
      }),
      await consume({
        nc: this.nc,
        stream: 'POS',
        durable: 'inventory-receipts',
        types: ['pos.receipt.completed'],
        handle,
        logger: { warn },
      }),
      // Own durable: replicas of an older release keep pulling inventory-receipts during a
      // rolling update and would drop event types they do not know yet.
      await consume({
        nc: this.nc,
        stream: 'POS',
        durable: 'inventory-refunds',
        types: ['pos.receipt.refunded'],
        handle,
        logger: { warn },
      }),
    );
    this.log.log('event relay and consumers started');
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.consumers.map((c) => c.stop()));
    await this.relay?.stop();
    await this.nc?.drain();
  }
}
