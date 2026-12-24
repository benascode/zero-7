import { Injectable } from '@nestjs/common';
import { ProductVariant, TransactionalConnection, type RequestContext } from '@vendure/core';
import { internalGtin } from '@zero7/shared';
import { VariantLookupService } from './variant-lookup.service';

/** How often an already used code is skipped before giving up. */
const MAX_ATTEMPTS = 20;

/**
 * Own barcodes for products without a manufacturer code (specification phase 2, section 5.2):
 * EAN-13 in the in-store range, numbered from a database sequence. The numbers are unique but
 * not gap-free: if a capture is aborted, its number stays unused.
 */
@Injectable()
export class InternalGtinService {
  constructor(
    private readonly connection: TransactionalConnection,
    private readonly variantLookupService: VariantLookupService,
  ) {}

  async next(ctx: RequestContext): Promise<string> {
    const variants = this.connection.getRepository(ctx, ProductVariant);
    // In the configured schema (DB_SCHEMA), as created by the migration
    const schema =
      (this.connection.rawConnection.options as { schema?: string }).schema ?? 'public';
    const sequence = `"${schema.replace(/"/g, '""')}"."zero7_internal_gtin_seq"`;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const rows: Array<{ seq: string }> = await variants.query(
        'SELECT nextval($1::regclass) AS seq',
        [sequence],
      );
      const gtin = internalGtin(Number(rows[0]?.seq));
      // A code from the in-store range may already have been entered by hand
      if (!(await this.variantLookupService.isGtinTaken(ctx, gtin))) return gtin;
    }
    throw new Error('Kein freier eigener Strichcode gefunden');
  }
}
