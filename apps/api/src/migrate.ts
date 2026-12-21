/**
 * Runs pending database migrations and exits. Runs as a job before every rollout (see
 * kubernetes/base/api/migrate-job.yaml and the migrate service in docker-compose/compose.yml).
 */
import { migrateOrThrow } from './run-migrations';
import { config } from './vendure-config';

migrateOrThrow(config)
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
