import type { MigrationInterface, QueryRunner } from 'typeorm';

function quoted(queryRunner: QueryRunner, name: string): string {
  const schema = (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
  return `"${schema.replaceAll('"', '""')}"."${name}"`;
}

/**
 * Retires the stock journal of the commerce core: stock movements live in the inventory
 * service since ADR-0008. Stock levels, purchase prices and minimum stock stay in the
 * Vendure tables and move with `zero7ctl stock export` / `zero7ctl stock import`
 * (README, Operations). The journal is kept as the read-only archive
 * `inventory_entry_archive` (its append-only triggers stay attached), so the history of
 * earlier movements is not lost.
 */
export class DropInventoryEntry1797552000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE IF EXISTS ${quoted(queryRunner, 'inventory_entry')} RENAME TO "inventory_entry_archive"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE IF EXISTS ${quoted(queryRunner, 'inventory_entry_archive')} RENAME TO "inventory_entry"`,
    );
  }
}
