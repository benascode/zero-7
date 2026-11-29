import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Allow, Ctx, Transaction, type RequestContext } from '@vendure/core';
import { captureProduct } from '../permissions';
import type { CaptureProductInput } from '../services/capture-input';
// Kein «import type»: Nest braucht die Klassen zur Laufzeit für die Dependency Injection.
// eslint-disable-next-line @typescript-eslint/consistent-type-imports
import { ProductCaptureService } from '../services/product-capture.service';

@Resolver()
export class ProductCaptureResolver {
  constructor(private readonly productCaptureService: ProductCaptureService) {}

  @Mutation()
  @Transaction()
  @Allow(captureProduct.Permission)
  captureProduct(@Ctx() ctx: RequestContext, @Args() args: { input: CaptureProductInput }) {
    return this.productCaptureService.capture(ctx, args.input);
  }
}
