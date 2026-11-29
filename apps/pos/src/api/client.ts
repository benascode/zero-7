/**
 * Zugriff auf die Admin-API (GraphQL). Die Anmeldung läuft über ein httpOnly-Cookie: Das Token ist
 * für Skripte nie lesbar. JSON-Anfragen lösen einen CORS-Preflight aus und erfüllen damit den
 * CSRF-Schutz der API.
 */
const API_URL: string = import.meta.env.VITE_ADMIN_API_URL ?? '/admin-api';

export type ApiErrorKind =
  | 'network' // Server nicht erreichbar
  | 'forbidden' // nicht angemeldet oder keine Berechtigung
  | 'input' // fachlicher Fehler, Meldung ist für die Anzeige gedacht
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

/** Wertet eine Antwort der API aus (getrennt vom Netzwerkzugriff, damit es testbar bleibt). */
export function parseResponse<T>(status: number, body: GraphQLBody<T> | undefined): T {
  const error = body?.errors?.[0];
  if (error) {
    const code = error.extensions?.code;
    if (code === 'FORBIDDEN' || code === 'UNAUTHORIZED') {
      throw new ApiError('Nicht angemeldet oder keine Berechtigung', 'forbidden');
    }
    // Fachliche Fehler (z. B. «Strichcode bereits vergeben») und Eingabefehler des Schemas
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

/** Meldung für die Anzeige, auch bei unerwarteten Fehlern. */
export function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Unerwarteter Fehler';
}
