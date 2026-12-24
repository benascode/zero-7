/**
 * End-to-end test with a real PostgreSQL and NATS JetStream. Runs only when
 * ZERO7_IT_DATABASE_URL and ZERO7_IT_NATS_URL are set (CI service containers).
 */
import { createEvent, type Envelope } from '@zero7/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleOnce } from './inbox.js';
import { connectNats, consume, ensureStreams, jetStreamPublisher } from './nats.js';
import { enqueue, OutboxRelay } from './outbox.js';
import { pgDb } from './pg.js';
import { messagingSchema } from './sql.js';

const databaseUrl = process.env.ZERO7_IT_DATABASE_URL;
const natsUrl = process.env.ZERO7_IT_NATS_URL;

describe.skipIf(!databaseUrl || !natsUrl)('outbox -> NATS -> inbox', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const db = pgDb(pool);
  let nc: Awaited<ReturnType<typeof connectNats>>;

  beforeAll(async () => {
    await pool.query('DROP TABLE IF EXISTS "inbox_event", "outbox_event"');
    for (const statement of messagingSchema().up) {
      await pool.query(statement);
    }
    nc = await connectNats({ servers: natsUrl!, name: 'zero7-it' });
    await ensureStreams(nc);
    await ensureStreams(nc); // idempotent
  });

  afterAll(async () => {
    await nc?.drain();
    await pool.end();
  });

  it('delivers each committed event exactly once to the handler', async () => {
    const code = `IT-${Date.now()}`;
    const event = createEvent('commerce.order.cancelled', 'commerce', {
      orderCode: code,
      lines: [],
    });
    await db.transaction((tx) => enqueue(tx, event));

    const relay = new OutboxRelay({ db, publish: jetStreamPublisher(nc) });
    expect(await relay.drain()).toBe(1);
    // A crash after publishing re-sends the row: the broker drops the duplicate.
    await pool.query('UPDATE "outbox_event" SET "published_at" = NULL WHERE "id" = $1', [event.id]);
    expect(await relay.drain()).toBe(1);

    const handled: Envelope[] = [];
    const received = new Promise<void>((resolve) => {
      void consume({
        nc,
        stream: 'COMMERCE',
        durable: `it-${Date.now()}`,
        types: ['commerce.order.cancelled'],
        handle: async (e) => {
          if (e.id !== event.id) return;
          const first = await handleOnce(db, 'it', e, async () => {
            handled.push(e);
          });
          // Redelivery of the same event is a no-op.
          expect(
            await handleOnce(db, 'it', e, async () => {
              handled.push(e);
            }),
          ).toBe(false);
          if (first) resolve();
        },
      }).then((c) => received.finally(() => c.stop()));
    });
    await received;
    expect(handled.map((e) => e.data)).toEqual([{ orderCode: code, lines: [] }]);

    const jsm = await (await import('@nats-io/jetstream')).jetstreamManager(nc);
    const msgs = await jsm.streams.getMessage('COMMERCE', {
      last_by_subj: 'commerce.order.cancelled',
    });
    expect(msgs?.json<Envelope>().id).toBe(event.id);
  });
});
