import { messagingSchema } from '@zero7/messaging';
import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Outbox and inbox of the commerce service (ADR-0008). Hand-written: the tables
 * belong to @zero7/messaging, not to a TypeORM entity. They live in the
 * configured schema (DB_SCHEMA).
 */
function schema(queryRunner: QueryRunner): string {
  return (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
}

export class MessagingOutbox1797379200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const statement of messagingSchema(schema(queryRunner)).up) {
      await queryRunner.query(statement);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const statement of messagingSchema(schema(queryRunner)).down) {
      await queryRunner.query(statement);
    }
  }
}
