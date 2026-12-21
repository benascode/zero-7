import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sequence for own barcodes (specification phase 2, section 5.2). Written by hand: a sequence
 * belongs to no entity and therefore never shows up in generated migrations. Upper bound = the
 * largest sequence number that fits into an own EAN-13. The sequence lives in the configured
 * schema (DB_SCHEMA), not in the connection's search path.
 */
function sequenceName(queryRunner: QueryRunner): string {
  const schema = (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
  return `"${schema.replace(/"/g, '""')}"."zero7_internal_gtin_seq"`;
}

export class EigeneStrichcodes1794813287469 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<any> {
    await queryRunner.query(
      `CREATE SEQUENCE ${sequenceName(queryRunner)} AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 9999999999 NO CYCLE`,
      undefined,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<any> {
    await queryRunner.query(`DROP SEQUENCE ${sequenceName(queryRunner)}`, undefined);
  }
}
