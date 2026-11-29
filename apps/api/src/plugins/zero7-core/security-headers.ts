import type { NextFunction, Request, Response } from 'express';

/**
 * Sicherheits-Header für alle API-Antworten (OWASP Secure Headers).
 * Die API liefert kein HTML ausser dem Dashboard; dessen CSP wird hier
 * bewusst nicht gesetzt, um Vite-Assets nicht zu blockieren.
 */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  res.removeHeader('X-Powered-By');
  next();
}
