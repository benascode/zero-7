import type { Envelope } from '@zero7/contracts';
import { tables, type Db, type Sql } from './sql.js';

/**
 * Runs handler at most once per event and consumer, in one transaction with
 * the inbox entry. Returns false if the event was processed before (redelivery).
 */
export async function handleOnce(
  db: Db,
  consumer: string,
  event: Envelope,
  handler: (tx: Sql, event: Envelope) => Promise<void>,
  schema?: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO ${tables(schema).inbox} ("event_id", "consumer") VALUES ($1, $2)
        ON CONFLICT DO NOTHING RETURNING "event_id"`,
      [event.id, consumer],
    );
    if (inserted.length === 0) {
      return false;
    }
    await handler(tx, event);
    return true;
  });
}
