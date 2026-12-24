import { runMigrations, type VendureConfig } from '@vendure/core';
import { DataSource } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

/**
 * Creates the configured schema if it is missing: TypeORM needs it before it writes its
 * migration table there. The services do the same (service-kit migrate). The name is
 * validated in env.ts (an identifier), so it can be quoted as is.
 */
async function ensureSchema(config: VendureConfig): Promise<void> {
  const o = config.dbConnectionOptions as PostgresConnectionOptions;
  if (!o.schema || o.schema === 'public') return;
  // A connection without the schema: TypeORM would set a search path to it.
  const ds = new DataSource({
    ...o,
    schema: undefined,
    entities: [],
    migrations: [],
    synchronize: false,
  });
  await ds.initialize();
  try {
    const found = await ds.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [o.schema]);
    // Only when missing: CREATE SCHEMA checks the right to create even with IF NOT EXISTS.
    if (found.length === 0) {
      await ds.query(`CREATE SCHEMA IF NOT EXISTS "${o.schema}"`);
    }
  } finally {
    await ds.destroy();
  }
}

/**
 * Runs pending migrations and throws if one failed. Outside its CLI Vendure only sets
 * `process.exitCode` on a failure and resolves, which a caller would not notice.
 */
export async function migrateOrThrow(config: VendureConfig): Promise<void> {
  await ensureSchema(config);
  const before = process.exitCode;
  process.exitCode = undefined;
  let unmatched = false;
  try {
    await runMigrations(config, {
      // An image without its compiled migrations would otherwise "succeed" doing nothing.
      onDiagnostic: (d) => {
        if (d.code === 'no-migrations-matched') unmatched = true;
      },
    });
    if (process.exitCode !== undefined && process.exitCode !== 0) {
      throw new Error('database migrations failed (see the log above)');
    }
    if (unmatched) throw new Error('no migration files found (see the log above)');
  } finally {
    process.exitCode = before;
  }
}
