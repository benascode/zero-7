import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { PosService } from './pos.service.js';

/** How often card/TWINT payments and refunds are settled in the background. */
const INTERVAL_MS = 60_000;

/** Once a minute (never overlapping): card/TWINT payments and refunds through Stripe. */
@Injectable()
export class BackgroundJobs implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('BackgroundJobs');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(private readonly pos: PosService) {}

  onApplicationBootstrap(): void {
    const stripe = this.pos.paymentSettings().cardPayments === 'stripe';
    if (!stripe) return;
    this.timer = setInterval(() => {
      this.running ??= this.run().finally(() => (this.running = undefined));
    }, INTERVAL_MS);
    this.timer.unref();
  }

  private async run(): Promise<void> {
    await this.pos
      .sweepPayments()
      .catch((err: unknown) => this.log.warn(`payments failed: ${String(err)}`));
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
