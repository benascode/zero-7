import { createEvent, type Envelope } from '@zero7/contracts';
import { describe, expect, it, vi } from 'vitest';
import { handleOnce } from './inbox.js';
import { handleMessage, retryDelayMs } from './nats.js';
import { enqueue, OutboxRelay } from './outbox.js';
import { messagingSchema, tables, type Db, type Sql } from './sql.js';

/** In-memory stand-in for the two tables; enough to test the SQL flow. */
class FakeDb implements Db {
  outbox: { id: string; subject: string; payload: string; published: boolean }[] = [];
  inbox = new Set<string>();
  committed = 0;
  rolledBack = 0;

  async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    const snapshot = { outbox: structuredClone(this.outbox), inbox: new Set(this.inbox) };
    try {
      const r = await fn(this.sql);
      this.committed++;
      return r;
    } catch (err) {
      this.outbox = snapshot.outbox;
      this.inbox = snapshot.inbox;
      this.rolledBack++;
      throw err;
    }
  }

  sql: Sql = {
    query: async <R>(text: string, params: unknown[] = []): Promise<R[]> => {
      if (text.startsWith('INSERT INTO "public"."outbox_event"')) {
        const [id, subject, payload] = params as string[];
        this.outbox.push({ id: id!, subject: subject!, payload: payload!, published: false });
        return [];
      }
      if (text.includes('FROM "public"."outbox_event"')) {
        const limit = params[0] as number;
        return this.outbox
          .filter((r) => !r.published)
          .slice(0, limit)
          .map((r) => ({ id: r.id, subject: r.subject, payload: JSON.parse(r.payload) })) as R[];
      }
      if (text.startsWith('UPDATE "public"."outbox_event"')) {
        const ids = params[0] as string[];
        for (const r of this.outbox) {
          if (ids.includes(r.id)) r.published = true;
        }
        return [];
      }
      if (text.startsWith('INSERT INTO "public"."inbox_event"')) {
        const key = `${params[0]}/${params[1]}`;
        if (this.inbox.has(key)) return [];
        this.inbox.add(key);
        return [{ event_id: params[0] }] as R[];
      }
      if (text.startsWith('DELETE FROM "public"."outbox_event"')) return [];
      throw new Error(`unexpected SQL: ${text}`);
    },
  };
}

const event = (code = 'Z7-1') =>
  createEvent('commerce.order.cancelled', 'commerce', { orderCode: code, lines: [] });

describe('outbox', () => {
  it('publishes pending events in order and marks them', async () => {
    const db = new FakeDb();
    const events = [event('a'), event('b'), event('c')];
    await db.transaction(async (tx) => {
      for (const e of events) await enqueue(tx, e);
    });
    const sent: string[] = [];
    const relay = new OutboxRelay({
      db,
      batchSize: 2,
      publish: async (subject, payload, id) => {
        expect(subject).toBe('commerce.order.cancelled');
        expect((JSON.parse(payload) as Envelope).id).toBe(id);
        sent.push(id);
      },
    });
    expect(await relay.drain()).toBe(3);
    expect(sent).toEqual(events.map((e) => e.id));
    expect(db.outbox.every((r) => r.published)).toBe(true);
    expect(await relay.drain()).toBe(0);
  });

  it('keeps an event that was not stored with its state change', async () => {
    const db = new FakeDb();
    await expect(
      db.transaction(async (tx) => {
        await enqueue(tx, event());
        throw new Error('state change failed');
      }),
    ).rejects.toThrow();
    expect(db.outbox).toHaveLength(0);
  });

  it('stops at the first failed publish and retries it later', async () => {
    const db = new FakeDb();
    const [a, b] = [event('a'), event('b')];
    await db.transaction(async (tx) => {
      await enqueue(tx, a);
      await enqueue(tx, b);
    });
    const warn = vi.fn();
    let fail = true;
    const sent: string[] = [];
    const relay = new OutboxRelay({
      db,
      logger: { warn },
      publish: async (_s, _p, id) => {
        if (id === b.id && fail) throw new Error('broker down');
        sent.push(id);
      },
    });
    expect(await relay.drain()).toBe(1);
    expect(warn).toHaveBeenCalledOnce();
    fail = false;
    expect(await relay.drain()).toBe(1);
    expect(sent).toEqual([a.id, b.id]);
  });

  it('start/stop runs the loop', async () => {
    const db = new FakeDb();
    await db.transaction((tx) => enqueue(tx, event()));
    const publish = vi.fn(async () => {});
    const relay = new OutboxRelay({ db, publish, intervalMs: 5 });
    relay.start();
    relay.start(); // idempotent
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    await relay.stop();
  });
});

describe('tables', () => {
  it('quotes the schema', () => {
    expect(tables('shop"x').outbox).toBe('"shop""x"."outbox_event"');
    expect(messagingSchema('z7').up.join()).toContain('"z7"."inbox_event"');
  });
});

describe('inbox', () => {
  it('runs the handler once per consumer', async () => {
    const db = new FakeDb();
    const e = event();
    const handler = vi.fn(async () => {});
    expect(await handleOnce(db, 'inventory', e, handler)).toBe(true);
    expect(await handleOnce(db, 'inventory', e, handler)).toBe(false);
    expect(await handleOnce(db, 'notification', e, handler)).toBe(true);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('forgets the event when the handler fails, so a retry runs it again', async () => {
    const db = new FakeDb();
    const e = event();
    await expect(
      handleOnce(db, 'inventory', e, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow();
    const handler = vi.fn(async () => {});
    expect(await handleOnce(db, 'inventory', e, handler)).toBe(true);
  });
});

describe('handleMessage', () => {
  const msg = (body: unknown, deliveryCount = 1) => ({
    subject: 'commerce.order.cancelled',
    info: { deliveryCount } as never,
    json: () => {
      if (body instanceof Error) throw body;
      return body;
    },
    ack: vi.fn(),
    nak: vi.fn(),
    term: vi.fn(),
  });

  it('acks after a successful handler', async () => {
    const m = msg(JSON.parse(JSON.stringify(event())));
    await handleMessage(m as never, { handle: async () => {} });
    expect(m.ack).toHaveBeenCalled();
  });

  it('naks with back-off when the handler fails', async () => {
    const m = msg(JSON.parse(JSON.stringify(event())), 3);
    await handleMessage(m as never, {
      handle: async () => {
        throw new Error('db down');
      },
    });
    expect(m.nak).toHaveBeenCalledWith(30_000);
  });

  it('terminates poison messages', async () => {
    for (const body of [new Error('not json'), { foo: 1 }]) {
      const m = msg(body);
      const handle = vi.fn();
      await handleMessage(m as never, { handle });
      expect(m.term).toHaveBeenCalled();
      expect(handle).not.toHaveBeenCalled();
    }
  });

  it('terminates events whose type does not match the subject', async () => {
    const m = { ...msg(JSON.parse(JSON.stringify(event()))), subject: 'commerce.order.placed' };
    const handle = vi.fn();
    await handleMessage(m as never, { handle });
    expect(m.term).toHaveBeenCalledWith('subject mismatch');
    expect(handle).not.toHaveBeenCalled();
  });

  it('caps the back-off', () => {
    expect([0, 1, 2, 5, 99].map(retryDelayMs)).toEqual([1_000, 1_000, 5_000, 600_000, 600_000]);
  });
});
