import type { NextFunction, Request, Response } from 'express';

/** CSP of JSON responses and assets: nothing may run or be framed. */
export const API_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** CSP of the admin dashboard, the only HTML the API serves. */
export const DASHBOARD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // The dashboard's UI libraries insert style elements at runtime (checked in a browser).
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * CSP of GraphiQL, which exists only in development (vendure-config.ts): it injects its
 * configuration as an inline script. In other environments the path is a 404.
 */
export const GRAPHIQL_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Security headers for every API response (OWASP Secure Headers). */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  if (req.path.startsWith('/dashboard')) {
    // Admin dashboard (Vite build): scripts only from the API origin; UI libraries insert
    // style elements at runtime, hence 'unsafe-inline' for styles only.
    res.setHeader('Content-Security-Policy', DASHBOARD_CSP);
  } else if (req.path.startsWith('/graphiql')) {
    res.setHeader('Content-Security-Policy', GRAPHIQL_CSP);
  } else {
    // JSON APIs and assets never need to run anything.
    res.setHeader('Content-Security-Policy', API_CSP);
  }
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.removeHeader('X-Powered-By');
  next();
}
