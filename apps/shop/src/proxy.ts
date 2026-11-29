import createMiddleware from 'next-intl/middleware';
import type { NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { buildCsp } from './lib/csp';

const handleI18nRouting = createMiddleware(routing);

/**
 * Pro Request: Nonce erzeugen, strikte CSP setzen, dann Sprach-Routing.
 * Next.js liest die Nonce aus dem CSP-Request-Header und versieht eigene Skripte damit.
 */
export default function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({
    nonce,
    isDev: process.env.NODE_ENV === 'development',
    apiOrigin: process.env.NEXT_PUBLIC_VENDURE_API_URL,
    assetOrigin: process.env.ASSET_HOST ? `https://${process.env.ASSET_HOST}` : undefined,
  });

  request.headers.set('x-nonce', nonce);
  request.headers.set('Content-Security-Policy', csp);

  const response = handleI18nRouting(request);
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Alles ausser API-Routen, Next-Interna und Dateien mit Endung
  matcher: ['/((?!api|_next|_vercel|.*\\..*).*)'],
};
