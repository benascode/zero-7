import { Args, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, type RequestContext } from '@vendure/core';
// Kein «import type»: Nest braucht die Klassen zur Laufzeit für die Dependency Injection.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { VariantLookupService } from '../services/variant-lookup.service';

@Resolver()
export class VariantLookupResolver {
  constructor(private readonly variantLookupService: VariantLookupService) {}

  @Query()
  @Allow(Permission.ReadCatalog, Permission.ReadProduct)
  variantByGtin(@Ctx() ctx: RequestContext, @Args() args: { gtin: string }) {
    return this.variantLookupService.findByGtin(ctx, args.gtin);
  }
}
