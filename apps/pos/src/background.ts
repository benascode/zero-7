import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { BookkeepingService } from './bookkeeping.service.js';
import { PosService } from './pos.service.js';

/** How often payments, refunds and bexio entries are settled in the background. */
const INTERVAL_MS = 60_000;

/**
 * Once a minute (never overlapping): card/TWINT payments and refunds through Stripe
 * (PosService.sweepPayments) and closed sessions to bexio (BookkeepingService.sweep).
 */
@Injectable()
export class BackgroundJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('BackgroundJobs');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly pos: PosService,
    private readonly bookkeeping: BookkeepingService,
  ) {}

  onApplicationBootstrap(): void {
    const stripe = this.pos.paymentSettings().cardPayments === 'stripe';
    if (!stripe && !this.bookkeeping.bexioEnabled) return;
    this.timer = setInterval(() => {
      this.running ??= this.run().finally(() => (this.running = undefined));
    }, INTERVAL_MS);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    for (const [name, job] of [
      ['payments', () => this.pos.sweepPayments()],
      ['bexio', () => this.bookkeeping.sweep()],
    ] as const) {
      await job().catch((err: unknown) => this.log.warn(`${name} failed: ${String(err)}`));
    }
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
