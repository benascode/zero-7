import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Schema changes of Vendure 3.9 (generated with `vendure migrate --generate`): price details on
 * order line references, quoted quantity/price on order lines, administrator invitations and a
 * combined job queue index. Every object is qualified with the configured schema (DB_SCHEMA).
 */
function in_(queryRunner: QueryRunner): (name: string) => string {
  const schema = (queryRunner.connection.options as { schema?: string }).schema ?? 'public';
  const s = `"${schema.replaceAll('"', '""')}"`;
  return (name) => `${s}."${name}"`;
}

export class Vendure391797764527120 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const t = in_(queryRunner);
    for (const sql of [
      `DROP INDEX ${t('IDX_9950eae3180f39c71978748bd0')}`,
      `DROP INDEX ${t('IDX_86bc376c56af8cefd41a847a95')}`,
      `ALTER TABLE ${t('order_line_reference')} ADD "pricedExactly" boolean`,
      `ALTER TABLE ${t('order_line_reference')} ADD "price" integer`,
      `ALTER TABLE ${t('order_line_reference')} ADD "priceWithTax" integer`,
      `ALTER TABLE ${t('order_line')} ADD "quotedQuantity" integer`,
      `ALTER TABLE ${t('order_line')} ADD "quotedLinePrice" integer`,
      `ALTER TABLE ${t('administrator')} ADD "invitedAt" TIMESTAMP`,
      `ALTER TABLE ${t('administrator')} ADD "invitedById" integer`,
      `CREATE INDEX "IDX_7d6859fe69a16df257c3600ec6" ON ${t('job_record')} ("queueName", "state", "createdAt")`,
      `ALTER TABLE ${t('administrator')} ADD CONSTRAINT "FK_968247b90d294bc94b04b7f48cf" FOREIGN KEY ("invitedById") REFERENCES ${t('administrator')}("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    ]) {
      await queryRunner.query(sql);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const t = in_(queryRunner);
    for (const sql of [
      `ALTER TABLE ${t('administrator')} DROP CONSTRAINT "FK_968247b90d294bc94b04b7f48cf"`,
      `DROP INDEX ${t('IDX_7d6859fe69a16df257c3600ec6')}`,
      `ALTER TABLE ${t('administrator')} DROP COLUMN "invitedById"`,
      `ALTER TABLE ${t('administrator')} DROP COLUMN "invitedAt"`,
      `ALTER TABLE ${t('order_line')} DROP COLUMN "quotedLinePrice"`,
      `ALTER TABLE ${t('order_line')} DROP COLUMN "quotedQuantity"`,
      `ALTER TABLE ${t('order_line_reference')} DROP COLUMN "priceWithTax"`,
      `ALTER TABLE ${t('order_line_reference')} DROP COLUMN "price"`,
      `ALTER TABLE ${t('order_line_reference')} DROP COLUMN "pricedExactly"`,
      `CREATE INDEX "IDX_86bc376c56af8cefd41a847a95" ON ${t('job_record')} ("createdAt")`,
      `CREATE INDEX "IDX_9950eae3180f39c71978748bd0" ON ${t('stock_level')} ("productVariantId")`,
    ]) {
      await queryRunner.query(sql);
    }
  }
}
