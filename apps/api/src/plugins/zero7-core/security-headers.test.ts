import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { API_CSP, DASHBOARD_CSP, GRAPHIQL_CSP, securityHeaders } from './security-headers';

function run(secure: boolean, path = '/shop-api') {
  const headers = new Map<string, string>();
  const res = {
    setHeader: (k: string, v: string) => headers.set(k, v),
    removeHeader: (k: string) => headers.delete(k),
  } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction;
  securityHeaders({ secure, path } as Request, res, next);
  return { headers, next };
}

describe('securityHeaders', () => {
  it('sets the base headers and calls next()', () => {
    const { headers, next } = run(false);
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('X-Frame-Options')).toBe('DENY');
    expect(headers.has('Strict-Transport-Security')).toBe(false);
    expect(next).toHaveBeenCalledOnce();
  });

  it('sets HSTS only over HTTPS', () => {
    const { headers } = run(true);
    expect(headers.get('Strict-Transport-Security')).toContain('max-age=63072000');
  });

  it('locks down JSON responses and allows the dashboard its own scripts only', () => {
    expect(run(true).headers.get('Content-Security-Policy')).toBe(API_CSP);
    const dash = run(true, '/dashboard/').headers.get('Content-Security-Policy');
    expect(dash).toBe(DASHBOARD_CSP);
    expect(dash).toContain("script-src 'self'");
    expect(dash).not.toMatch(/script-src[^;]*unsafe/);
    expect(run(true).headers.get('Cross-Origin-Resource-Policy')).toBe('same-site');
  });

  it('gives the development GraphiQL its own policy', () => {
    expect(run(false, '/graphiql/admin').headers.get('Content-Security-Policy')).toBe(GRAPHIQL_CSP);
  });
});
