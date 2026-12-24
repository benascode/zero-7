import createMiddleware from 'next-intl/middleware';
import type { NextRequest } from 'next/server';
import { routing } from './i18n/routing';
import { buildCsp } from './lib/csp';
import { env } from './lib/env';

const handleI18nRouting = createMiddleware(routing);

/**
 * Per request: create a nonce, set a strict CSP, then route by language.
 * Next.js reads the nonce from the CSP request header and adds it to its own scripts.
 */
export default function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const csp = buildCsp({
    nonce,
    isDev: env().NODE_ENV === 'development',
    apiOrigin: env().NEXT_PUBLIC_VENDURE_API_URL,
    // Assets come from the API by default (Vendure asset server); ASSET_HOST for a CDN.
    assetOrigin: env().ASSET_HOST
      ? `https://${env().ASSET_HOST}`
      : env().NEXT_PUBLIC_VENDURE_API_URL,
  });

  request.headers.set('x-nonce', nonce);
  request.headers.set('Content-Security-Policy', csp);

  const response = handleI18nRouting(request);
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  // Everything except API routes, Next internals and files with an extension
  matcher: ['/((?!api|_next|_vercel|.*\\..*).*)'],
};
