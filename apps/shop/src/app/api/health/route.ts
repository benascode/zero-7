export const dynamic = 'force-dynamic';

/** Health check for liveness/readiness probes. */
export function GET() {
  return Response.json({ status: 'ok' });
}
