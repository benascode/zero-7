export interface CspOptions {
  nonce: string;
  isDev: boolean;
  apiOrigin?: string;
  assetOrigin?: string;
}

/** Strikte Content-Security-Policy mit Nonce (OWASP, ASVS V14). */
export function buildCsp({ nonce, isDev, apiOrigin, assetOrigin }: CspOptions): string {
  const origin = (url?: string) => (url ? new URL(url).origin : '');
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'blob:', 'data:', origin(assetOrigin)],
    'font-src': ["'self'"],
    'connect-src': ["'self'", origin(apiOrigin), ...(isDev ? ['ws:'] : [])],
    'frame-src': ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.filter(Boolean).join(' ')}`);
  if (!isDev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}
