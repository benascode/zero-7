export interface CspOptions {
  nonce: string;
  isDev: boolean;
  apiOrigin?: string;
  assetOrigin?: string;
}

/** Strict Content-Security-Policy with a nonce (OWASP, ASVS V14). */
export function buildCsp({ nonce, isDev, apiOrigin, assetOrigin }: CspOptions): string {
  const origin = (url?: string) => (url ? new URL(url).origin : '');
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      // Ignored by browsers that support strict-dynamic; a fallback for older ones.
      'https://js.stripe.com',
      ...(isDev ? ["'unsafe-eval'"] : []),
    ],
    // Production HTML has no inline styles; Next.js puts the nonce on its own style tags.
    // The dev server injects styles without a nonce.
    'style-src': ["'self'", ...(isDev ? ["'unsafe-inline'"] : [`'nonce-${nonce}'`])],
    'img-src': ["'self'", 'blob:', 'data:', origin(assetOrigin), 'https://*.stripe.com'],
    'font-src': ["'self'"],
    // Stripe's Payment Element talks to its API from the browser (checkout page).
    'connect-src': [
      "'self'",
      origin(apiOrigin),
      'https://api.stripe.com',
      ...(isDev ? ['ws:'] : []),
    ],
    'frame-src': ["'self'", 'https://js.stripe.com', 'https://hooks.stripe.com'],
    'worker-src': ["'self'"],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v.filter(Boolean).join(' ')}`);
  if (!isDev) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}
