import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { sku, variantId } from '@zero7/contracts';
import { RequirePermission, ZodPipe, type Staff } from '@zero7/service-kit';
import { z } from 'zod';
import { InventoryService, type StockView } from './inventory.service.js';
import { correctionReasons, location } from './stock.js';

const qty = z.number().int().positive().max(100_000);
const reference = z.string().trim().min(1).max(100).optional();
/** Chosen by the client per booking: a retry with the same id does not book again. */
const requestId = z.uuid().optional();

const receipt = z.object({
  variantId,
  sku,
  location,
  quantity: qty,
  unitCost: z.number().int().nonnegative().max(100_000_000).optional(),
  supplier: z.string().trim().min(1).max(200).optional(),
  reference,
  requestId,
});
const transfer = z
  .object({
    variantId,
    sku,
    from: location,
    to: location,
    quantity: qty,
    reference,
    requestId,
  })
  .refine((t) => t.from !== t.to, {
    message: 'from and to must differ',
    path: ['to'],
  });
const correction = z.object({
  variantId,
  sku,
  location,
  quantity: z
    .number()
    .int()
    .min(-100_000)
    .max(100_000)
    .refine((n) => n !== 0, 'must not be 0'),
  reason: z.enum(correctionReasons),
  comment: z.string().trim().max(500).optional(),
  requestId,
});
const stockQty = z.number().int().nonnegative().max(100_000);
const opening = z.object({
  reference: z.string().trim().min(1).max(100),
  items: z
    .array(
      z.object({
        variantId,
        sku,
        shop: stockQty,
        storeroom: stockQty,
        unitCost: z.number().int().nonnegative().max(100_000_000).optional(),
        minStock: stockQty.optional(),
        supplier: z.string().trim().min(1).max(200).optional(),
      }),
    )
    .min(1)
    .max(1000)
    .refine((items) => new Set(items.map((i) => i.variantId)).size === items.length, {
      message: 'each variant only once',
    }),
});
const settings = z.object({
  sku,
  minStock: z.number().int().nonnegative().max(100_000).nullable().optional(),
  supplier: z.string().trim().min(1).max(200).nullable().optional(),
});

interface StaffRequest {
  staff?: Staff;
}

/** Purchase prices only for staff allowed to see them (specification phase 2, section 7). */
function redact(v: StockView, staff: Staff | undefined): StockView {
  return hasPermission(staff, 'ReadPurchasePrice')
    ? v
    : { ...v, averageCost: null, lastCost: null };
}

function hasPermission(staff: Staff | undefined, permission: string): boolean {
  return !!staff && (staff.permissions.has(permission) || staff.permissions.has('SuperAdmin'));
}

/** Staff API of the inventory service; reached through the ingress under /inventory. */
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Post('receipts')
  @RequirePermission('ReceiveStock')
  @HttpCode(201)
  async receipt(@Body(new ZodPipe(receipt)) b: z.output<typeof receipt>, @Req() req: StaffRequest) {
    // The supplier is purchasing master data: changing it needs that permission too.
    if (b.supplier && !hasPermission(req.staff, 'ManagePurchasing')) {
      throw new ForbiddenException('supplier needs ManagePurchasing');
    }
    const { supplier, requestId: id, ...movement } = b;
    return this.inventory.book(
      [{ ...movement, type: 'receipt', reference: b.reference }],
      req.staff?.userId ?? null,
      supplier === undefined ? undefined : { variantId: b.variantId, sku: b.sku, supplier },
      id,
    );
  }

  @Post('transfers')
  @RequirePermission('TransferStock')
  @HttpCode(201)
  transfer(@Body(new ZodPipe(transfer)) b: z.output<typeof transfer>, @Req() req: StaffRequest) {
    const base = { variantId: b.variantId, sku: b.sku, reference: b.reference };
    return this.inventory.book(
      [
        {
          ...base,
          location: b.from,
          type: 'transfer-out',
          quantity: -b.quantity,
        },
        { ...base, location: b.to, type: 'transfer-in', quantity: b.quantity },
      ],
      req.staff?.userId ?? null,
      undefined,
      b.requestId,
    );
  }

  @Post('corrections')
  @RequirePermission('AdjustStock')
  @HttpCode(201)
  correction(
    @Body(new ZodPipe(correction)) b: z.output<typeof correction>,
    @Req() req: StaffRequest,
  ) {
    const { requestId: id, ...movement } = b;
    return this.inventory.book(
      [{ ...movement, type: 'correction' }],
      req.staff?.userId ?? null,
      undefined,
      id,
    );
  }

  /**
   * Opening stock of variants without bookings (zero7ctl stock import): the cutover from
   * another system or the commerce core. Purchasing data needs ManagePurchasing too.
   */
  @Post('opening-stock')
  @RequirePermission('ManageStocktake')
  @HttpCode(200)
  opening(@Body(new ZodPipe(opening)) b: z.output<typeof opening>, @Req() req: StaffRequest) {
    const purchasing = b.items.some(
      (i) => i.unitCost !== undefined || i.minStock !== undefined || i.supplier !== undefined,
    );
    if (purchasing && !hasPermission(req.staff, 'ManagePurchasing')) {
      throw new ForbiddenException(
        'purchase prices, minimum stock and supplier need ManagePurchasing',
      );
    }
    return this.inventory.importOpening(b.items, b.reference, req.staff?.userId ?? null);
  }

  @Put('variants/:variantId')
  @RequirePermission('ManagePurchasing')
  @HttpCode(204)
  async setVariant(
    @Param('variantId', new ZodPipe(variantId)) id: string,
    @Body(new ZodPipe(settings)) b: z.output<typeof settings>,
  ): Promise<void> {
    await this.inventory.setVariant(id, b.sku, {
      minStock: b.minStock,
      supplier: b.supplier,
    });
  }

  @Get('variants/:variantId')
  @RequirePermission('ReadCatalog')
  async stock(@Param('variantId', new ZodPipe(variantId)) id: string, @Req() req: StaffRequest) {
    const v = await this.inventory.stock(id);
    if (!v) throw new NotFoundException();
    return redact(v, req.staff);
  }

  @Get('receipts/:reference')
  @RequirePermission('ReadCatalog')
  async receiptLines(
    @Param('reference', new ZodPipe(z.string().trim().min(1).max(100)))
    ref: string,
  ) {
    const lines = await this.inventory.receiptLines(ref);
    if (lines.length === 0) throw new NotFoundException('no goods receipt with this reference');
    return lines;
  }

  @Get('reorder-list')
  @RequirePermission('ReadCatalog')
  async reorderList(@Req() req: StaffRequest) {
    return (await this.inventory.reorderList()).map((v) => redact(v, req.staff));
  }

  @Get('clarification-list')
  @RequirePermission('ReadCatalog')
  async clarificationList(@Req() req: StaffRequest) {
    return (await this.inventory.clarificationList()).map((v) => redact(v, req.staff));
  }
}
