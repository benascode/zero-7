import { Args, Query, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Permission, type RequestContext } from '@vendure/core';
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
