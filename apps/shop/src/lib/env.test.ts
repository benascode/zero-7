import { describe, expect, it } from 'vitest';
import { parseEnv } from './env';

describe('shop settings', () => {
  it('has development defaults', () => {
    const e = parseEnv({});
    expect(e.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3001');
    expect(e.STORE_EMAIL).toBeUndefined();
  });

  it('treats empty values as unset', () => {
    expect(
      parseEnv({ STRIPE_PUBLISHABLE_KEY: '', STORE_UID: ' ' }).STRIPE_PUBLISHABLE_KEY,
    ).toBeUndefined();
  });

  it('requires the operator in production', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(/STORE_LEGAL_NAME/);
    const e = parseEnv({
      NODE_ENV: 'production',
      STORE_LEGAL_NAME: 'Muster GmbH',
      STORE_EMAIL: 'shop@example.ch',
    });
    expect(e.STORE_LEGAL_NAME).toBe('Muster GmbH');
  });

  it('rejects malformed values', () => {
    expect(() => parseEnv({ STRIPE_PUBLISHABLE_KEY: 'sk_test_secret' })).toThrow();
    expect(() => parseEnv({ STORE_UID: 'CHE-123' })).toThrow();
    expect(() => parseEnv({ NEXT_PUBLIC_SITE_URL: 'javascript:alert(1)' })).toThrow();
    expect(() => parseEnv({ ASSET_HOST: 'evil.example/x' })).toThrow();
    expect(parseEnv({ ASSET_HOST: 'api.example.ch:8443' }).ASSET_HOST).toBe('api.example.ch:8443');
  });
});
