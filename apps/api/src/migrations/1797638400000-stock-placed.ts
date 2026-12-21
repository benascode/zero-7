import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Running total of online-order units allocated per variant (placed orders and items
 * added later), written in the order's transaction. With the inventory service's
 * booked total (onlineSold) the stock mirror knows the units allocated but not booked
 * yet. Hand-written: the table belongs to the events plugin.
 */
function table(queryRunner: QueryRunner): string {
  const schema = (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
  return `"${schema.replaceAll('"', '""')}"."zero7_stock_placed"`;
}

export class StockPlaced1797638400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE ${table(queryRunner)} (
        "productVariantId" integer PRIMARY KEY,
        "units" bigint NOT NULL DEFAULT 0
      )`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE ${table(queryRunner)}`);
  }
}
