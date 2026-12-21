import type { Db, Sql } from './sql.js';

/** The parts of a node-postgres Pool used here (pg stays an optional peer). */
interface PgClient {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  release(): void;
}
export interface PgPool {
  connect(): Promise<PgClient>;
}

/** Adapts a node-postgres Pool to Db (BEGIN/COMMIT on one pooled connection). */
export function pgDb(pool: PgPool): Db {
  return {
    async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      const tx: Sql = {
        query: async <R>(text: string, params?: unknown[]) =>
          (await client.query(text, params)).rows as R[],
      };
      try {
        await client.query('BEGIN');
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
