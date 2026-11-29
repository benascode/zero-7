import { bootstrap, runMigrations } from '@vendure/core';
import { env } from './env';
import { config } from './vendure-config';

// Vendure aktiviert die Shutdown-Hooks selbst (sauberes Beenden bei SIGTERM).
async function main() {
  if (env.RUN_MIGRATIONS_ON_START) {
    await runMigrations(config);
  }
  await bootstrap(config);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
