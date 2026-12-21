import { createPool, migrate, pgDb } from '@zero7/service-kit';
import { env } from './env.js';
import { migrations } from './migrations.js';

// Runs as its own job before each rollout (ADR-0003); pods never migrate on start.
const pool = createPool(env, 'zero7-notification-migrate');
try {
  const applied = await migrate(pgDb(pool), migrations(env.DB_SCHEMA), env.DB_SCHEMA);
  console.warn(applied.length ? `applied: ${applied.join(', ')}` : 'schema up to date');
} finally {
  await pool.end();
}
