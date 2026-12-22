import { messagingSchema } from '@zero7/messaging';
import type { Migration } from '@zero7/service-kit';

/** Schema of the notification database (ADR-0003: only through migrations). */
export function migrations(schema: string): Migration[] {
  return [
    {
      id: '0001-delivery',
      up: [
        // One row per e-mail; the inbox (messaging schema) makes each event count once.
        `CREATE TABLE "delivery" (
          "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          "event_id" uuid NOT NULL,
          "kind" varchar(40) NOT NULL,
          "recipient" varchar(320) NOT NULL,
          "subject" varchar(300) NOT NULL,
          "status" varchar(10) NOT NULL CHECK ("status" IN ('sent', 'skipped')),
          "message_id" varchar(300),
          "created_at" timestamptz NOT NULL DEFAULT now(),
          UNIQUE ("event_id", "kind")
        )`,
        `CREATE INDEX "delivery_created" ON "delivery" ("created_at")`,
        ...messagingSchema(schema).up,
      ],
    },
    {
      id: '0002-delivery-failed',
      up: [
        // A recipient the mail server refuses for good (unknown address): logged, not retried.
        `ALTER TABLE "delivery" DROP CONSTRAINT "delivery_status_check"`,
        `ALTER TABLE "delivery" ADD CONSTRAINT "delivery_status_check"
          CHECK ("status" IN ('sent', 'skipped', 'failed'))`,
      ],
    },
  ];
}
