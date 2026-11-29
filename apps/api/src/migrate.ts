/**
 * Führt ausstehende Datenbank-Migrationen aus und beendet sich.
 * In Kubernetes als Job vor jedem Rollout (siehe deploy/k8s/base/api/migrate-job.yaml).
 */
import { runMigrations } from '@vendure/core';
import { config } from './vendure-config';

runMigrations(config)
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
