import { MigrationInterface, QueryRunner } from 'typeorm';

export class InventarGrundlagen1794565574498 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<any> {
    await queryRunner.query(
      `CREATE TABLE "inventory_entry" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "type" character varying(20) NOT NULL, "reason" character varying(20), "quantity" integer NOT NULL, "stockOnHandAfter" integer NOT NULL, "reference" character varying(100), "comment" text, "id" SERIAL NOT NULL, "productVariantId" integer NOT NULL, "stockLocationId" integer NOT NULL, "userId" integer, "unitCost" integer, CONSTRAINT "inventory_entry_quantity_not_zero" CHECK ("quantity" <> 0), CONSTRAINT "PK_6194458c6b3641b5a2d0388b8b7" PRIMARY KEY ("id"))`,
      undefined,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_0b2c70c62ad4a7fa977cdc95d1" ON "inventory_entry" ("stockLocationId") `,
      undefined,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_223a4667de72352ef4e137e820" ON "inventory_entry" ("reference") `,
      undefined,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_367c4966a9049eb323423285a7" ON "inventory_entry" ("productVariantId", "createdAt") `,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" ADD "customFieldsGtin" character varying(14)`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" ADD CONSTRAINT "UQ_e8df830c8cd63b00d7674d9d9a3" UNIQUE ("customFieldsGtin")`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" ADD "customFieldsPurchasepriceaverage" integer`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" ADD "customFieldsPurchasepricelast" integer`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" ADD "customFieldsMinstock" integer`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" ADD CONSTRAINT "FK_2de8fab41a27c61196c39fb4e0c" FOREIGN KEY ("productVariantId") REFERENCES "product_variant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" ADD CONSTRAINT "FK_0b2c70c62ad4a7fa977cdc95d14" FOREIGN KEY ("stockLocationId") REFERENCES "stock_location"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" ADD CONSTRAINT "FK_53aa155b0c28a6b5be36716b57f" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
      undefined,
    );

    // Added by hand: the stock journal is append-only. The database itself prevents UPDATE,
    // DELETE and TRUNCATE; corrections are made by a reversing entry only.
    await queryRunner.query(
      `
            CREATE FUNCTION "inventory_entry_append_only"() RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'inventory_entry ist append-only: % ist nicht erlaubt', TG_OP;
            END;
            $$ LANGUAGE plpgsql`,
      undefined,
    );
    await queryRunner.query(
      `CREATE TRIGGER "inventory_entry_no_update_delete" BEFORE UPDATE OR DELETE ON "inventory_entry" FOR EACH ROW EXECUTE FUNCTION "inventory_entry_append_only"()`,
      undefined,
    );
    await queryRunner.query(
      `CREATE TRIGGER "inventory_entry_no_truncate" BEFORE TRUNCATE ON "inventory_entry" FOR EACH STATEMENT EXECUTE FUNCTION "inventory_entry_append_only"()`,
      undefined,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<any> {
    await queryRunner.query(
      `DROP TRIGGER "inventory_entry_no_truncate" ON "inventory_entry"`,
      undefined,
    );
    await queryRunner.query(
      `DROP TRIGGER "inventory_entry_no_update_delete" ON "inventory_entry"`,
      undefined,
    );
    await queryRunner.query(`DROP FUNCTION "inventory_entry_append_only"()`, undefined);
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" DROP CONSTRAINT "FK_53aa155b0c28a6b5be36716b57f"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" DROP CONSTRAINT "FK_0b2c70c62ad4a7fa977cdc95d14"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "inventory_entry" DROP CONSTRAINT "FK_2de8fab41a27c61196c39fb4e0c"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" DROP COLUMN "customFieldsMinstock"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" DROP COLUMN "customFieldsPurchasepricelast"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" DROP COLUMN "customFieldsPurchasepriceaverage"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" DROP CONSTRAINT "UQ_e8df830c8cd63b00d7674d9d9a3"`,
      undefined,
    );
    await queryRunner.query(
      `ALTER TABLE "product_variant" DROP COLUMN "customFieldsGtin"`,
      undefined,
    );
    await queryRunner.query(`DROP INDEX "IDX_367c4966a9049eb323423285a7"`, undefined);
    await queryRunner.query(`DROP INDEX "IDX_223a4667de72352ef4e137e820"`, undefined);
    await queryRunner.query(`DROP INDEX "IDX_0b2c70c62ad4a7fa977cdc95d1"`, undefined);
    await queryRunner.query(`DROP TABLE "inventory_entry"`, undefined);
  }
}
