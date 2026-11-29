import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * Laufnummer für eigene Strichcodes (Spezifikation Phase 2, Abschnitt 5.2). Von Hand geschrieben:
 * Eine Sequenz gehört zu keiner Entität und erscheint deshalb nicht in generierten Migrationen.
 * Obergrenze = grösste Laufnummer, die in einen eigenen EAN-13 passt. Die Sequenz liegt im
 * konfigurierten Schema (DB_SCHEMA), nicht im Suchpfad der Verbindung.
 */
function sequenceName(queryRunner: QueryRunner): string {
    const schema = (queryRunner.connection.options as { schema?: string }).schema ?? "public";
    return `"${schema.replace(/"/g, '""')}"."zero7_internal_gtin_seq"`;
}

export class EigeneStrichcodes1794813287469 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE SEQUENCE ${sequenceName(queryRunner)} AS bigint START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 9999999999 NO CYCLE`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`DROP SEQUENCE ${sequenceName(queryRunner)}`, undefined);
   }

}
