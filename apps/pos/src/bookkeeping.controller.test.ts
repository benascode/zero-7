import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { BookkeepingController, periodInput } from './bookkeeping.controller.js';
import type { BookkeepingService } from './bookkeeping.service.js';

const asked: [string, string][] = [];
const service = {
  entries: () => Promise.resolve([]),
  csv: (from: string, to: string) => {
    asked.push([from, to]);
    return Promise.resolve('csv');
  },
} as unknown as BookkeepingService;
const controller = new BookkeepingController(service);
const headers = new Map<string, string>();
const res = { setHeader: (name: string, value: string) => headers.set(name, value) };

describe('CSV export of the books', () => {
  it('downloads a period with both days in the file name', async () => {
    await expect(controller.csv({ from: '2026-12-01', to: '2026-12-31' }, res)).resolves.toBe(
      'csv',
    );
    expect(asked.at(-1)).toEqual(['2026-12-01', '2026-12-31']);
    expect(headers.get('Content-Disposition')).toBe(
      'attachment; filename="kasse-2026-12-01_2026-12-31.csv"',
    );
  });

  it('refuses a period that ends before it starts or is longer than a year', async () => {
    await expect(controller.csv({ from: '2026-12-02', to: '2026-12-01' }, res)).rejects.toThrow(
      BadRequestException,
    );
    await expect(controller.csv({ from: '2025-01-01', to: '2026-01-02' }, res)).rejects.toThrow(
      'at most 366 days',
    );
    await expect(controller.csv({ from: '2024-01-01', to: '2024-12-31' }, res)).resolves.toBe(
      'csv',
    );
  });

  it('lists the entries of a period and checks its length', async () => {
    await expect(controller.entries({ from: '2026-12-01', to: '2026-12-31' })).resolves.toEqual({
      entries: [],
    });
    await expect(controller.entries({ from: '2025-01-01', to: '2026-01-02' })).rejects.toThrow(
      'at most 366 days',
    );
  });

  it('still takes the single day of older tills', () => {
    expect(periodInput.parse({ date: '2026-12-24' })).toEqual({
      from: '2026-12-24',
      to: '2026-12-24',
    });
    expect(periodInput.safeParse({ date: '2026-12-24', to: '2026-12-25' }).success).toBe(false);
    expect(periodInput.safeParse({ date: '0000-01-01' }).success).toBe(false);
  });
});
