/**
 * Minimal SQL access the outbox and inbox need. TypeORM's EntityManager, a
 * node-postgres client and most query builders fit it with a one-line adapter,
 * so this package stays independent of the ORM a service uses.
 */
export interface Sql {
  query<R = Record<string, unknown>>(text: string, params?: unknown[]): Promise<R[]>;
}

/** Runs fn in one database transaction (commit on success, rollback on error). */
export interface Db {
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
}

/** Quoted, schema-qualified table names (the schema is configurable per service). */
export function tables(schema = 'public'): { outbox: string; inbox: string } {
  const q = (name: string) => `"${name.replaceAll('"', '""')}"`;
  return { outbox: `${q(schema)}.${q('outbox_event')}`, inbox: `${q(schema)}.${q('inbox_event')}` };
}

/**
 * Schema of the outbox and inbox tables (PostgreSQL). Services add it to their
 * own migrations (ADR-0003); nothing creates tables at runtime.
 */
export function messagingSchema(schema = 'public'): { up: string[]; down: string[] } {
  const t = tables(schema);
  return {
    up: [
      `CREATE TABLE ${t.outbox} (
        "id" uuid PRIMARY KEY,
        -- Insertion order; created_at is the same for all events of one transaction.
        "seq" bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
        "subject" varchar(255) NOT NULL,
        "payload" jsonb NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "published_at" timestamptz
      )`,
      `CREATE INDEX "outbox_event_pending" ON ${t.outbox} ("seq") WHERE "published_at" IS NULL`,
      `CREATE TABLE ${t.inbox} (
        "event_id" uuid NOT NULL,
        "consumer" varchar(100) NOT NULL,
        "processed_at" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("event_id", "consumer")
      )`,
    ],
    down: [`DROP TABLE ${t.inbox}`, `DROP TABLE ${t.outbox}`],
  };
}
