import { Inject, Injectable } from '@nestjs/common';
import type { Envelope } from '@zero7/contracts';
import type { Sql } from '@zero7/messaging';
import type { Env } from './env.js';
import { PermanentMailError, type Mailer } from './mailer.js';
import { receiptMail } from './receipt-mail.js';
import { orderConfirmation, reorderNotice, type Mail } from './templates.js';
import { ENV, MAILER } from './tokens.js';

/** The e-mail an event leads to, if any. */
export function mailFor(
  event: Envelope,
  env: Pick<Env, 'REORDER_EMAIL_TO'>,
): { kind: string; mail: Mail } | undefined {
  switch (event.type) {
    case 'commerce.order.placed': {
      const mail = orderConfirmation(event.data as Envelope<'commerce.order.placed'>['data']);
      return mail && { kind: 'order-confirmation', mail };
    }
    case 'inventory.reorder.required': {
      const data = event.data as Envelope<'inventory.reorder.required'>['data'];
      const mail = reorderNotice(data, env.REORDER_EMAIL_TO);
      return mail && { kind: 'reorder-notice', mail };
    }
    case 'pos.receipt.emailed':
      return {
        kind: 'receipt',
        mail: receiptMail(event.data as Envelope<'pos.receipt.emailed'>['data']),
      };
    default:
      return undefined;
  }
}

@Injectable()
export class NotificationService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Sends the e-mail for an event and records it in the delivery log, inside the
   * inbox transaction: a failed send rolls back and the event is retried. A crash
   * between send and commit can send twice (at-least-once), never zero times.
   */
  async deliver(tx: Sql, event: Envelope): Promise<void> {
    const next = mailFor(event, this.env);
    if (!next) {
      return;
    }
    let messageId: string | undefined;
    let status: 'sent' | 'skipped' | 'failed';
    try {
      messageId = await this.mailer.send(next.mail);
      status = messageId ? 'sent' : 'skipped';
    } catch (err) {
      // Refused for good (unknown address): recorded once, not retried forever.
      if (!(err instanceof PermanentMailError)) throw err;
      status = 'failed';
    }
    await tx.query(
      `INSERT INTO "delivery" ("event_id", "kind", "recipient", "subject", "status", "message_id")
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("event_id", "kind") DO NOTHING`,
      [
        event.id,
        next.kind,
        next.mail.to,
        next.mail.subject.slice(0, 300),
        status,
        messageId?.slice(0, 300) ?? null,
      ],
    );
  }

  /** Deletes deliveries past the retention period (the log holds e-mail addresses). */
  async prune(tx: Sql): Promise<void> {
    await tx.query(
      `DELETE FROM "delivery" WHERE "created_at" < now() - make_interval(days => $1)`,
      [this.env.DELIVERY_RETENTION_DAYS],
    );
  }
}
