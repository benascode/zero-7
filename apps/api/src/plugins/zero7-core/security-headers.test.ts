import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { securityHeaders } from './security-headers';

function run(secure: boolean) {
  const headers = new Map<string, string>();
  const res = {
    setHeader: (k: string, v: string) => headers.set(k, v),
    removeHeader: (k: string) => headers.delete(k),
  } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  securityHeaders({ secure } as Request, res, next);
  return { headers, next };
}

describe('securityHeaders', () => {
  it('setzt die Basis-Header und ruft next()', () => {
    const { headers, next } = run(false);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('X-Frame-Options')).toBe('DENY');
    expect(headers.has('Strict-Transport-Security')).toBe(false);
    expect(next).toHaveBeenCalledOnce();
  });

  it('setzt HSTS nur bei HTTPS', () => {
    const { headers } = run(true);
    expect(headers.get('Strict-Transport-Security')).toContain('max-age=63072000');
  });
});
