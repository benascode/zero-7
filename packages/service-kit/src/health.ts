import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';

/** Readiness checks of a service (database, event bus); provided by the service module. */
export const READINESS_CHECKS = Symbol('READINESS_CHECKS');
export type ReadinessCheck = { name: string; check: () => Promise<void> };

/** /health/live: the process runs. /health/ready: all dependencies answer. */
@Controller('health')
export class HealthController {
  constructor(@Inject(READINESS_CHECKS) private readonly checks: ReadinessCheck[]) {}

  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{ status: 'ok' }> {
    const failed: string[] = [];
    await Promise.all(
      this.checks.map(async (c) => {
        try {
          await c.check();
        } catch {
          failed.push(c.name);
        }
      }),
    );
    if (failed.length > 0) {
      throw new ServiceUnavailableException({ status: 'unavailable', failed });
    }
    return { status: 'ok' };
  }
}
