import { cookies } from 'next/headers';
import { env } from './env';

/**
 * Shop API (Vendure) from the server only: the browser never talks to the commerce API.
 * The Vendure session token lives in an httpOnly cookie of the shop domain; server actions
 * renew it when Vendure sends a new one (sign-in, first cart line).
 */
const shopApiUrl = () => env().VENDURE_SHOP_API_URL ?? env().NEXT_PUBLIC_VENDURE_API_URL;

/** Channel of the online shop (ADR-0007), a public identifier. */
const CHANNEL_TOKEN = 'shop';

export const SESSION_COOKIE = 'zero7_session';

export class ShopApiError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'ShopApiError';
  }
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: { message: string; extensions?: { code?: string } }[];
}

export async function shopApi<T>(
  query: string,
  variables: Record<string, unknown> = {},
  languageCode?: string,
): Promise<T> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  const url = new URL(shopApiUrl());
  if (languageCode) url.searchParams.set('languageCode', languageCode);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'vendure-token': CHANNEL_TOKEN,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ShopApiError('shop API unreachable', 'NETWORK');
  }
  const next = response.headers.get('vendure-auth-token');
  if (next && next !== token) {
    try {
      jar.set(SESSION_COOKIE, next, {
        httpOnly: true,
        secure: env().NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: 60 * 60 * 24 * 365,
      });
    } catch {
      // Server components cannot set cookies; only actions start sessions.
    }
  }
  const body = (await response.json().catch(() => ({}))) as GraphQLResponse<T>;
  const error = body.errors?.[0];
  if (error) throw new ShopApiError(error.message, error.extensions?.code);
  if (!response.ok || !body.data) {
    throw new ShopApiError(`shop API answered ${response.status}`, 'SERVER');
  }
  return body.data;
}

/** Ends the session on the shop side (sign-out). */
export async function dropSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

/** Error results of Vendure mutations (union with ErrorResult). */
export interface ErrorResult {
  __typename: string;
  errorCode?: string;
  message?: string;
}

export function isError(result: unknown): result is ErrorResult & { errorCode: string } {
  return typeof result === 'object' && result !== null && 'errorCode' in result;
}
