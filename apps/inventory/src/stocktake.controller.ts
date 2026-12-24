import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { sku, variantId } from '@zero7/contracts';
import { RequirePermission, ZodPipe, type Staff } from '@zero7/service-kit';
import { z } from 'zod';
import { location } from './stock.js';
import { StocktakeService, type Stocktake } from './stocktake.service.js';

const id = z.uuid();
const open = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('full'),
    reference: z.string().trim().min(1).max(100),
  }),
  z.object({
    kind: z.literal('partial'),
    reference: z.string().trim().min(1).max(100),
    location: location.optional(),
    variants: z.array(z.object({ variantId, sku })).min(1).max(5000),
  }),
]);
const count = z.object({
  items: z
    .array(
      z
        .object({
          variantId,
          sku,
          location,
          counted: z.number().int().nonnegative().max(100_000).optional(),
          add: z.number().int().min(-100_000).max(100_000).optional(),
        })
        .refine((i) => (i.counted === undefined) !== (i.add === undefined), {
          message: 'either counted or add',
        }),
    )
    .min(1)
    .max(1000),
});
const close = z.object({ uncounted: z.enum(['zero', 'keep']) });

interface StaffRequest {
  staff?: Staff;
}

/** Purchase prices and stock values only for staff allowed to see them (spec section 7). */
function redact(s: Stocktake, staff: Staff | undefined): Stocktake {
  const allowed =
    !!staff && (staff.permissions.has('ReadPurchasePrice') || staff.permissions.has('SuperAdmin'));
  return allowed
    ? s
    : {
        ...s,
        lines: s.lines.map((l) => ({ ...l, averageCost: null, value: null })),
      };
}

/** Stocktakes (spec 5.6): the manager opens and closes, staff count on several devices. */
@Controller('inventory/stocktakes')
export class StocktakeController {
  constructor(private readonly stocktakes: StocktakeService) {}

  @Post()
  @RequirePermission('ManageStocktake')
  @HttpCode(201)
  async open(@Body(new ZodPipe(open)) b: z.output<typeof open>, @Req() req: StaffRequest) {
    const scope = b.kind === 'partial' ? { variants: b.variants, location: b.location } : {};
    return redact(
      await this.stocktakes.open(b.kind, b.reference, scope, req.staff?.userId ?? null),
      req.staff,
    );
  }

  @Get()
  @RequirePermission('CountStock')
  list() {
    return this.stocktakes.list();
  }

  @Get(':id')
  @RequirePermission('CountStock')
  async get(@Param('id', new ZodPipe(id)) stocktakeId: string, @Req() req: StaffRequest) {
    return redact(await this.stocktakes.get(stocktakeId), req.staff);
  }

  @Post(':id/counts')
  @RequirePermission('CountStock')
  @HttpCode(200)
  async count(
    @Param('id', new ZodPipe(id)) stocktakeId: string,
    @Body(new ZodPipe(count)) b: z.output<typeof count>,
    @Req() req: StaffRequest,
  ) {
    return redact(
      await this.stocktakes.count(stocktakeId, b.items, req.staff?.userId ?? null),
      req.staff,
    );
  }

  @Post(':id/close')
  @RequirePermission('ManageStocktake')
  @HttpCode(200)
  async close(
    @Param('id', new ZodPipe(id)) stocktakeId: string,
    @Body(new ZodPipe(close)) b: z.output<typeof close>,
    @Req() req: StaffRequest,
  ) {
    return redact(
      await this.stocktakes.close(stocktakeId, b.uncounted, req.staff?.userId ?? null),
      req.staff,
    );
  }

  @Post(':id/cancel')
  @RequirePermission('ManageStocktake')
  @HttpCode(200)
  async cancel(@Param('id', new ZodPipe(id)) stocktakeId: string, @Req() req: StaffRequest) {
    return redact(await this.stocktakes.cancel(stocktakeId, req.staff?.userId ?? null), req.staff);
  }
}
