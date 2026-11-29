export const dynamic = 'force-dynamic';

/** Health-Check für Container Apps (Liveness/Readiness). */
export function GET() {
  return Response.json({ status: 'ok' });
}
