import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { shopChannelGuard } from './shop-channel-guard';

function run(req: { query?: Record<string, unknown>; headers?: Record<string, unknown> }) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  shopChannelGuard(
    { query: {}, headers: {}, ...req } as unknown as Request,
    res as unknown as Response,
    next as unknown as NextFunction,
  );
  return { res, next };
}

describe('shopChannelGuard', () => {
  it('lets requests with the shop channel token pass (header or query)', () => {
    expect(run({ headers: { 'vendure-token': 'shop' } }).next).toHaveBeenCalledOnce();
    expect(run({ query: { 'vendure-token': 'shop' } }).next).toHaveBeenCalledOnce();
  });

  it.each([
    ['ohne Token', {}],
    ['mit fremdem Token', { headers: { 'vendure-token': 'default-channel' } }],
    [
      'Query übersteuert den Header',
      { headers: { 'vendure-token': 'shop' }, query: { 'vendure-token': 'x' } },
    ],
    ['Token mehrfach', { query: { 'vendure-token': ['shop', 'x'] } }],
  ])('weist ab: %s', (_label, req) => {
    const { res, next } = run(req);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
});
