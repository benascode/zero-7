interface Req {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}
interface Res {
  setHeader(name: string, value: string): unknown;
  status(code: number): { json(body: unknown): unknown };
}

const mutating = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Express middleware for the staff APIs:
 * - changing requests must be JSON. Browsers cannot send JSON cross-origin without a
 *   CORS preflight, which the services never allow: no CSRF with the session cookie.
 * - responses are never cached and never sniffed.
 */
export function apiHardening() {
  return (req: Req, res: Res, next: () => void): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const type = String(req.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim()
      .toLowerCase();
    if (mutating.has(req.method) && type !== 'application/json') {
      res.status(415).json({ statusCode: 415, message: 'content-type must be application/json' });
      return;
    }
    next();
  };
}
