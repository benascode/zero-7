import type { Envelope } from '@zero7/contracts';
import { tables, type Db, type Sql } from './sql.js';

/**
 * Stores an event in the outbox. Call it with the transaction that changes the
 * state the event describes: either both are committed or neither.
 */
export async function enqueue(tx: Sql, event: Envelope, schema?: string): Promise<void> {
  await tx.query(
    `INSERT INTO ${tables(schema).outbox} ("id", "subject", "payload") VALUES ($1, $2, $3)`,
    [event.id, event.type, JSON.stringify(event)],
  );
}

/** Publishes one event; resolves once the broker stored it. */
export type Publish = (subject: string, payload: string, messageId: string) => Promise<void>;

export interface Logger {
  warn(message: string, meta?: Record<string, unknown>): void;
}

export interface OutboxRelayOptions {
  db: Db;
  publish: Publish;
  batchSize?: number;
  intervalMs?: number;
  /** Published rows older than this are deleted (default 7 days). */
  retentionDays?: number;
  /** Database schema of the outbox table (default public). */
  schema?: string;
  logger?: Logger;
}

interface Row {
  id: string;
  subject: string;
  payload: unknown;
}

/**
 * Moves committed outbox rows to the broker. Several relays may run at once:
 * rows are locked with SKIP LOCKED, so each event is published by one relay.
 * Delivery is at least once (a crash after publishing re-sends the row); the
 * broker de-duplicates by message id and consumers by their inbox.
 */
export class OutboxRelay {
  private readonly batchSize: number;
  private readonly intervalMs: number;
  private readonly retentionDays: number;
  private readonly table: string;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopped = true;

  constructor(private readonly opts: OutboxRelayOptions) {
    this.batchSize = opts.batchSize ?? 100;
    this.intervalMs = opts.intervalMs ?? 1000;
    this.retentionDays = opts.retentionDays ?? 7;
    this.table = tables(opts.schema).outbox;
  }

  /** Publishes pending events in batches until none are left; returns the count. */
  async drain(): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.publishBatch();
      total += n;
      if (n < this.batchSize) {
        return total;
      }
    }
  }

  async publishBatch(): Promise<number> {
    return this.opts.db.transaction(async (tx) => {
      const rows = await tx.query<Row>(
        `SELECT "id", "subject", "payload" FROM ${this.table}
          WHERE "published_at" IS NULL ORDER BY "seq"
          LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );
      const done: string[] = [];
      for (const row of rows) {
        const payload = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload);
        try {
          await this.opts.publish(row.subject, payload, row.id);
        } catch (err) {
          // Keep order per subject: stop at the first failure, retry on the next tick.
          this.opts.logger?.warn('outbox publish failed', { id: row.id, error: String(err) });
          break;
        }
        done.push(row.id);
      }
      if (done.length > 0) {
        await tx.query(
          `UPDATE ${this.table} SET "published_at" = now() WHERE "id" = ANY($1::uuid[])`,
          [done],
        );
      }
      return done.length;
    });
  }

  /** Deletes published events after the retention period. */
  async prune(): Promise<void> {
    await this.opts.db.transaction((tx) =>
      tx.query(
        `DELETE FROM ${this.table} WHERE "published_at" < now() - make_interval(days => $1)`,
        [this.retentionDays],
      ),
    );
  }

  start(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    let ticks = 0;
    const tick = async () => {
      try {
        await this.drain();
        if (ticks++ % 3600 === 0) {
          await this.prune();
        }
      } catch (err) {
        this.opts.logger?.warn('outbox relay failed', { error: String(err) });
      }
    };
    const loop = () => {
      this.running = tick().finally(() => {
        if (!this.stopped) {
          this.timer = setTimeout(loop, this.intervalMs);
        }
      });
    };
    loop();
  }

  /** Stops the loop and waits for a running batch to finish. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }
}
