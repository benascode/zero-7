import { BadRequestException, Controller, Get, Query, Res } from '@nestjs/common';
import { RequirePermission, ZodPipe } from '@zero7/service-kit';
import { z } from 'zod';
import { BookkeepingService, type BookEntry } from './bookkeeping.service.js';

/** Longest period of one export: a business year (366 days) at most. */
const MAX_PERIOD_DAYS = 366;

// A calendar day; PostgreSQL has no year 0000.
const day = z.iso.date().refine((d) => !d.startsWith('0000'), 'no year 0000');
const dayInput = z.object({ date: day }).strict();
// One day (`date`, as tills of an older release ask) or a period from one day to another.
export const periodInput = z.union([
  z.object({ from: day, to: day }).strict(),
  dayInput.transform(({ date }) => ({ from: date, to: date })),
]);

/** Checks a period: it ends on or after its start and is at most a year long. */
function checkPeriod({ from, to }: { from: string; to: string }): void {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days < 1) throw new BadRequestException('the period ends before it starts');
  if (days > MAX_PERIOD_DAYS) {
    throw new BadRequestException(`a period has at most ${MAX_PERIOD_DAYS} days`);
  }
}

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

/** The books of the till for store management: closings per day, CSV per day or period. */
@Controller('pos/bookkeeping')
export class BookkeepingController {
  constructor(private readonly bookkeeping: BookkeepingService) {}

  /** Closings and corrections of a day or a period. */
  @Get('entries')
  @RequirePermission('ManagePos')
  async entries(
    @Query(new ZodPipe(periodInput)) query: z.output<typeof periodInput>,
  ): Promise<{ entries: BookEntry[] }> {
    checkPeriod(query);
    return { entries: await this.bookkeeping.entries(query.from, query.to) };
  }

  /** The compound entries from one day to another (both included) as CSV download. */
  @Get('csv')
  @RequirePermission('ManagePos')
  async csv(
    @Query(new ZodPipe(periodInput)) query: z.output<typeof periodInput>,
    @Res({ passthrough: true }) res: HeaderResponse,
  ): Promise<string> {
    checkPeriod(query);
    const csv = await this.bookkeeping.csv(query.from, query.to);
    const name = query.from === query.to ? query.from : `${query.from}_${query.to}`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="kasse-${name}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return csv;
  }
}
