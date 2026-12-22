import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { RequirePermission, ZodPipe } from '@zero7/service-kit';
import { z } from 'zod';
import { BookkeepingService, type BookEntry } from './bookkeeping.service.js';

const dayInput = z.object({ date: z.iso.date() }).strict();
const kindInput = z.enum(['sessions', 'corrections']);

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

/** The books of the till for store management: closings per day, CSV, bexio. */
@Controller('pos/bookkeeping')
export class BookkeepingController {
  constructor(private readonly bookkeeping: BookkeepingService) {}

  /** Closings and corrections of a day with their bexio state. */
  @Get('entries')
  @RequirePermission('ManagePos')
  async entries(
    @Query(new ZodPipe(dayInput)) query: z.output<typeof dayInput>,
  ): Promise<{ bexio: boolean; entries: BookEntry[] }> {
    return {
      bexio: this.bookkeeping.bexioEnabled,
      entries: await this.bookkeeping.day(query.date),
    };
  }

  /** The compound entries of a day as CSV download. */
  @Get('csv')
  @RequirePermission('ManagePos')
  async csv(
    @Query(new ZodPipe(dayInput)) query: z.output<typeof dayInput>,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<string> {
    const csv = await this.bookkeeping.dayCsv(query.date);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="kasse-${query.date}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }

  /** Queues an entry for bexio (again, after a refusal) and sends it at once. */
  @Post(':kind/:id/bexio')
  @HttpCode(202)
  @RequirePermission('ManagePos')
  async sendToBexio(
    @Param('kind', new ZodPipe(kindInput)) kind: z.output<typeof kindInput>,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.bookkeeping.queue(kind === 'sessions' ? 'session' : 'correction', id.toLowerCase());
    await this.bookkeeping.sweep();
  }
}
