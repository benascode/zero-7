/**
 * Access to the admin API (GraphQL). Sign-in uses an httpOnly cookie: scripts can never read the
 * token. JSON requests trigger a CORS preflight and so satisfy the API's CSRF protection.
 */
const API_URL: string = import.meta.env.VITE_ADMIN_API_URL ?? '/admin-api';

export type ApiErrorKind =
  | 'network' // server unreachable
  | 'forbidden' // not signed in or no permission
  | 'input' // business error, the message is meant for display
  | 'server';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface GraphQLBody<T> {
  data?: T | null;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

/** Evaluates an API response (separate from the network call so it stays testable). */
export function parseResponse<T>(status: number, body: GraphQLBody<T> | undefined): T {
  const error = body?.errors?.[0];
  if (error) {
    const code = error.extensions?.code;
    if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED') {
      throw new ApiError('Nicht angemeldet oder keine Berechtigung', 'forbidden');
    }
    // Business errors (e.g. «Strichcode bereits vergeben») and schema input errors
    if (code === 'USER_INPUT_ERROR' || code === 'BAD_USER_INPUT' || code === 'C_USER_INPUT_ERROR') {
      throw new ApiError(error.message, 'input');
    }
    throw new ApiError(error.message || 'Fehler auf dem Server', 'server');
  }
  if (status === 401 || status === 403) {
    throw new ApiError('Nicht angemeldet oder keine Berechtigung', 'forbidden');
  }
  if (status < 200 || status >= 300 || !body || body.data === null || body.data === undefined) {
    throw new ApiError(`Fehler auf dem Server (${status})`, 'server');
  }
  return body.data;
}

export async function request<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  let response: Response;
  let body: GraphQLBody<T> | undefined;
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    body = (await response.json().catch(() => undefined)) as GraphQLBody<T> | undefined;
  } catch {
    throw new ApiError('Keine Verbindung zum Server', 'network');
  }
  return parseResponse(response.status, body);
}

/** Message for display, also for unexpected errors. */
export function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Unerwarteter Fehler';
}
