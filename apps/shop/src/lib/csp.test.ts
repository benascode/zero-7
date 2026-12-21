import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';

const directive = (csp: string, name: string) =>
  csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

describe('buildCsp', () => {
  it('allows no inline scripts or styles without a nonce in production', () => {
    const csp = buildCsp({
      nonce: 'abc',
      isDev: false,
      apiOrigin: 'https://api.example.ch/shop-api',
    });
    expect(directive(csp, 'script-src')).toBe(
      "script-src 'self' 'nonce-abc' 'strict-dynamic' https://js.stripe.com",
    );
    expect(directive(csp, 'style-src')).toBe("style-src 'self' 'nonce-abc'");
    expect(directive(csp, 'connect-src')).toBe(
      "connect-src 'self' https://api.example.ch https://api.stripe.com",
    );
    expect(directive(csp, 'worker-src')).toBe("worker-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('unsafe');
  });

  it('relaxes only in development mode', () => {
    const csp = buildCsp({ nonce: 'abc', isDev: true });
    expect(directive(csp, 'style-src')).toContain("'unsafe-inline'");
    expect(directive(csp, 'script-src')).toContain("'unsafe-eval'");
    expect(csp).not.toContain('upgrade-insecure-requests');
  });
});
