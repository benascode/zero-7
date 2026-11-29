import { Injectable } from '@nestjs/common';
// Kein «import type»: Nest braucht die Klassen zur Laufzeit für die Dependency Injection.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { ProductVariant, TransactionalConnection, type RequestContext } from '@vendure/core';
import { internalGtin } from '@zero7/shared';
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { VariantLookupService } from './variant-lookup.service';

/** Wie oft ein bereits vergebener Code übersprungen wird, bevor die Vergabe aufgibt. */
const MAX_ATTEMPTS = 20;

/**
 * Eigene Strichcodes für Artikel ohne Hersteller-Code (Spezifikation Phase 2, Abschnitt 5.2):
 * EAN-13 im für interne Zwecke reservierten Bereich, fortlaufend aus einer Datenbank-Sequenz.
 * Die Nummern sind eindeutig, aber nicht lückenlos: Bricht eine Erfassung ab, bleibt ihre Nummer
 * unbenutzt.
 */
@Injectable()
export class InternalGtinService {
  constructor(
    private readonly connection: TransactionalConnection,
    private readonly variantLookupService: VariantLookupService,
  ) {}

  async next(ctx: RequestContext): Promise<string> {
    const variants = this.connection.getRepository(ctx, ProductVariant);
    // Im konfigurierten Schema (DB_SCHEMA), wie in der Migration angelegt
    const schema =
      (this.connection.rawConnection.options as { schema?: string }).schema ?? 'public';
    const sequence = `"${schema.replace(/"/g, '""')}"."zero7_internal_gtin_seq"`;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const rows: Array<{ seq: string }> = await variants.query(
        'SELECT nextval($1::regclass) AS seq',
        [sequence],
      );
      const gtin = internalGtin(Number(rows[0]?.seq));
      // Ein Code aus dem internen Bereich kann schon von Hand erfasst worden sein
      if (!(await this.variantLookupService.isGtinTaken(ctx, gtin))) return gtin;
    }
    throw new Error('Kein freier eigener Strichcode gefunden');
  }
}
