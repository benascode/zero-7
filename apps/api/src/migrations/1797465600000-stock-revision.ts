import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Last applied inventory revision per variant (ADR-0008). Stock snapshots from the
 * inventory service can arrive out of order; an older revision must not overwrite a
 * newer stock level. Hand-written: the table belongs to the events plugin.
 */
function table(queryRunner: QueryRunner): string {
  const schema = (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
  return `"${schema.replaceAll('"', '""')}"."zero7_stock_revision"`;
}

export class StockRevision1797465600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE ${table(queryRunner)} (
        "productVariantId" integer PRIMARY KEY,
        "revision" bigint NOT NULL
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE ${table(queryRunner)}`);
  }
}
