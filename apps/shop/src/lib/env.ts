import { z } from 'zod';
import { SWISS_UID } from '@zero7/shared';

/**
 * Shop settings, validated once at start (instrumentation.ts) and on first use: a wrong or
 * missing value stops the shop instead of failing on some page later.
 * NEXT_PUBLIC_* names are kept for compatibility; the browser bundle does not use them.
 */
const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

/** A bare host name (with optional port), as used in the CSP and image URLs. */
function isHost(value: string): boolean {
  try {
    return new URL(`https://${value}`).host === value.toLowerCase();
  } catch {
    return false;
  }
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    NEXT_PUBLIC_SITE_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3001'),
    NEXT_PUBLIC_VENDURE_API_URL: z
      .url({ protocol: /^https?$/ })
      .default('http://localhost:3000/shop-api'),
    /** Server-side URL of the shop API on the internal network. */
    VENDURE_SHOP_API_URL: optional.pipe(z.url({ protocol: /^https?$/ }).optional()),
    /** Host name of the image CDN or object store. */
    ASSET_HOST: optional.pipe(
      z.string().refine(isHost, 'host name, optionally with port').optional(),
    ),
    STRIPE_PUBLISHABLE_KEY: optional.pipe(
      z
        .string()
        .regex(/^pk_(test|live)_\w+$/)
        .optional(),
    ),
    /** Operator of the shop for the imprint, privacy policy and terms (Swiss UWG Art. 3 lit. s). */
    STORE_LEGAL_NAME: optional.pipe(z.string().max(200).optional()),
    STORE_EMAIL: optional.pipe(z.email().optional()),
    STORE_PHONE: optional.pipe(
      z
        .string()
        .regex(/^\+?[0-9 ()-]{6,30}$/)
        .optional(),
    ),
    /** Swiss company number, e.g. CHE-123.456.789 (optional for sole proprietors). */
    STORE_UID: optional.pipe(z.string().regex(SWISS_UID).optional()),
    /** Person responsible for the content (imprint). */
    STORE_REPRESENTATIVE: optional.pipe(z.string().max(200).optional()),
    /** No mail is sent (no mail server yet): the shop promises no confirmation by e-mail. */
    EMAIL_DISABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .superRefine((e, ctx) => {
    if (e.NODE_ENV !== 'production') return;
    const required = { STORE_LEGAL_NAME: e.STORE_LEGAL_NAME, STORE_EMAIL: e.STORE_EMAIL };
    for (const [key, value] of Object.entries(required)) {
      if (!value)
        ctx.addIssue({ code: 'custom', path: [key], message: 'required in production (imprint)' });
    }
  });

export type ShopEnv = z.infer<typeof schema>;

let cached: ShopEnv | undefined;

/** Parses process.env once; throws with every invalid setting named. */
export function env(): ShopEnv {
  if (cached) return cached;
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid shop settings: ${problems}`);
  }
  cached = result.data;
  return cached;
}

/** For tests only. */
export function parseEnv(source: Record<string, string | undefined>): ShopEnv {
  return schema.parse(source);
}
