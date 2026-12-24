import { readFileSync } from 'node:fs';
import { pgDb, type Db, type Sql } from '@zero7/messaging';
import pg from 'pg';
import type { BaseEnv } from './env.js';

/** Connection pool with TLS (certificate verified) and the service schema as search path. */
export function createPool(env: BaseEnv, applicationName: string): pg.Pool {
  return new pg.Pool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database: env.DB_NAME,
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    application_name: applicationName,
    max: 10,
    options: `-c search_path=${quoteIdent(env.DB_SCHEMA)}`,
    ssl: env.DB_SSL
      ? {
          rejectUnauthorized: true,
          // Path from the trusted service configuration, not from a request.
          // eslint-disable-next-line security/detect-non-literal-fs-filename
          ...(env.DB_SSL_CA_FILE ? { ca: readFileSync(env.DB_SSL_CA_FILE, 'utf8') } : {}),
        }
      : false,
  });
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export { pgDb, type Db, type Sql };

/** One schema migration: an ordered list of SQL statements, applied in one transaction. */
export interface Migration {
  id: string;
  up: string[];
}

/**
 * Applies pending migrations in id order (ADR-0003). An advisory lock makes
 * concurrent runs (several pods) wait instead of migrating twice.
 */
export async function migrate(db: Db, migrations: Migration[], schema: string): Promise<string[]> {
  const ids = migrations.map((m) => m.id);
  if (new Set(ids).size !== ids.length || ids.some((id, i) => i > 0 && id <= ids[i - 1]!)) {
    throw new Error('migration ids must be unique and ascending');
  }
  return db.transaction(async (tx: Sql) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`zero7-migrate:${schema}`]);
    await tx.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`);
    await tx.query(
      `CREATE TABLE IF NOT EXISTS ${quoteIdent(schema)}."schema_migration" (
        "id" varchar(100) PRIMARY KEY, "applied_at" timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Set(
      (
        await tx.query<{ id: string }>(`SELECT "id" FROM ${quoteIdent(schema)}."schema_migration"`)
      ).map((r) => r.id),
    );
    const applied: string[] = [];
    for (const m of migrations) {
      if (done.has(m.id)) continue;
      for (const statement of m.up) {
        await tx.query(statement);
      }
      await tx.query(`INSERT INTO ${quoteIdent(schema)}."schema_migration" ("id") VALUES ($1)`, [
        m.id,
      ]);
      applied.push(m.id);
    }
    return applied;
  });
}
