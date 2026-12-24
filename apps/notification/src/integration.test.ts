/** Delivery log against a real PostgreSQL; runs when ZERO7_IT_DATABASE_URL is set (CI). */
import { createEvent } from '@zero7/contracts';
import { handleOnce } from '@zero7/messaging';
import { migrate, pgDb } from '@zero7/service-kit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from './env.js';
import { PermanentMailError, type Mailer } from './mailer.js';
import { migrations } from './migrations.js';
import { NotificationService } from './notification.service.js';
import type { Mail } from './templates.js';

const url = process.env.ZERO7_IT_DATABASE_URL;
const schema = `notification_it_${process.pid}`;

describe.skipIf(!url)('notification service (PostgreSQL)', () => {
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const db = pgDb(pool);
  const sent: Mail[] = [];
  let failNext = false;
  let refuseNext = false;
  const mailer: Mailer = {
    send: (mail) => {
      if (failNext) {
        failNext = false;
        return Promise.reject(new Error('smtp down'));
      }
      if (refuseNext) {
        refuseNext = false;
        return Promise.reject(new PermanentMailError(550));
      }
      sent.push(mail);
      return Promise.resolve(`<${sent.length}@example.ch>`);
    },
  };
  const env = { REORDER_EMAIL_TO: 'lager@example.ch', DELIVERY_RETENTION_DAYS: 180 } as Env;
  const service = new NotificationService(env, mailer);
  const deliver = (event: ReturnType<typeof createEvent>) =>
    handleOnce(db, 'notification', event, (tx, e) => service.deliver(tx, e), schema);

  beforeAll(async () => {
    expect(await migrate(db, migrations(schema), schema)).toEqual([
      '0001-delivery',
      '0002-delivery-failed',
    ]);
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pool.end();
  });

  it('sends once per event, retries after a failed send and logs the delivery', async () => {
    const event = createEvent('inventory.reorder.required', 'inventory', {
      sku: 'B-100',
      variantId: '12',
      onHand: 1,
      minimum: 5,
    });
    failNext = true;
    await expect(deliver(event)).rejects.toThrow('smtp down');
    expect(await deliver(event)).toBe(true);
    expect(await deliver(event)).toBe(false); // redelivery: already handled
    expect(sent).toHaveLength(1);

    const { rows } = await pool.query(
      `SELECT "kind", "recipient", "status", "message_id" FROM "delivery"`,
    );
    expect(rows).toEqual([
      {
        kind: 'reorder-notice',
        recipient: 'lager@example.ch',
        status: 'sent',
        message_id: '<1@example.ch>',
      },
    ]);
  });

  it('records a recipient refused for good once, without retrying', async () => {
    const event = createEvent('inventory.reorder.required', 'inventory', {
      sku: 'B-200',
      variantId: '13',
      onHand: 0,
      minimum: 2,
    });
    refuseNext = true;
    expect(await deliver(event)).toBe(true);
    const { rows } = await pool.query(`SELECT "status" FROM "delivery" WHERE "event_id" = $1`, [
      event.id,
    ]);
    expect(rows).toEqual([{ status: 'failed' }]);
  });

  it('prunes deliveries past the retention period', async () => {
    await pool.query(`UPDATE "delivery" SET "created_at" = now() - interval '181 days'`);
    await db.transaction((tx) => service.prune(tx));
    expect((await pool.query(`SELECT 1 FROM "delivery"`)).rowCount).toBe(0);
  });
});
