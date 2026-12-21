import { bootstrap } from '@vendure/core';
import { env } from './env';
import { migrateOrThrow } from './run-migrations';
import { config } from './vendure-config';

// Vendure enables the shutdown hooks itself (clean exit on SIGTERM).
async function main() {
  if (env.RUN_MIGRATIONS_ON_START) {
    await migrateOrThrow(config);
  }
  // Raw request bodies for the signature check of the Stripe webhook (zero7-payments).
  await bootstrap(config, { nestApplicationOptions: { rawBody: true } });
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
