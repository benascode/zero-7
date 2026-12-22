import { messagingSchema } from '@zero7/messaging';
import type { Migration } from '@zero7/service-kit';

/** Rejects UPDATE and DELETE: receipts and the cash journal are append-only. */
const appendOnly = (table: string) => [
  `CREATE TRIGGER "${table}_append_only" BEFORE UPDATE OR DELETE ON "${table}"
    FOR EACH ROW EXECUTE FUNCTION "reject_change"()`,
  `CREATE TRIGGER "${table}_no_truncate" BEFORE TRUNCATE ON "${table}"
    FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"()`,
];

/** Schema of the pos database (ADR-0003: only through migrations). */
export function migrations(schema: string): Migration[] {
  return [
    {
      id: '0001-pos',
      up: [
        `CREATE FUNCTION "reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$`,
        // A register is a device or till; only the central one has a cash drawer (spec A2).
        `CREATE TABLE "register" (
          "id" uuid PRIMARY KEY,
          "name" varchar(100) NOT NULL UNIQUE,
          "cash_drawer" boolean NOT NULL DEFAULT false,
          "location" varchar(20) NOT NULL DEFAULT 'shop' CHECK ("location" IN ('shop', 'storeroom')),
          "created_at" timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE UNIQUE INDEX "register_one_cash_drawer" ON "register" (("cash_drawer")) WHERE "cash_drawer"`,
        `CREATE TABLE "cash_session" (
          "id" uuid PRIMARY KEY,
          "register_id" uuid NOT NULL REFERENCES "register" ("id"),
          "opened_at" timestamptz NOT NULL DEFAULT now(),
          "opened_by" varchar(64) NOT NULL,
          "opening_float" integer NOT NULL DEFAULT 0 CHECK ("opening_float" >= 0),
          "closed_at" timestamptz,
          "closed_by" varchar(64),
          "counted_cash" integer CHECK ("counted_cash" >= 0),
          "expected_cash" integer
        )`,
        // At most one open session per register.
        `CREATE UNIQUE INDEX "cash_session_one_open" ON "cash_session" ("register_id")
          WHERE "closed_at" IS NULL`,
        // Gap-free receipt numbers per year.
        `CREATE TABLE "receipt_counter" ("year" integer PRIMARY KEY, "last" integer NOT NULL)`,
        `CREATE TABLE "receipt" (
          "id" uuid PRIMARY KEY,
          "number" varchar(20) NOT NULL UNIQUE,
          "session_id" uuid NOT NULL REFERENCES "cash_session" ("id"),
          "payment" varchar(10) NOT NULL CHECK ("payment" IN ('cash', 'card', 'twint')),
          "total" integer NOT NULL,
          "rounding" integer NOT NULL,
          "payable" integer NOT NULL,
          "lines" jsonb NOT NULL,
          "vat" jsonb NOT NULL,
          "created_by" varchar(64) NOT NULL,
          "created_at" timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE INDEX "receipt_session" ON "receipt" ("session_id")`,
        `CREATE TABLE "journal_entry" (
          "seq" bigint PRIMARY KEY,
          "kind" varchar(20) NOT NULL CHECK ("kind" IN ('session-opened', 'receipt', 'session-closed')),
          "at" timestamptz NOT NULL,
          "payload" jsonb NOT NULL,
          "hash" char(64) NOT NULL
        )`,
        ...appendOnly('receipt'),
        ...appendOnly('journal_entry'),
        ...messagingSchema(schema).up,
      ],
    },
    {
      // Device binding (spec A2): a register is usable only on the device paired with it.
      id: '0002-device-binding',
      up: [
        `ALTER TABLE "register" ADD COLUMN "device_token_hash" char(64) UNIQUE`,
        `ALTER TABLE "register" ADD COLUMN "paired_at" timestamptz`,
        `CREATE TABLE "register_pairing" (
          "code_hash" char(64) PRIMARY KEY,
          "register_id" uuid NOT NULL REFERENCES "register" ("id"),
          "expires_at" timestamptz NOT NULL,
          "created_by" varchar(100) NOT NULL
        )`,
        `ALTER TABLE "journal_entry" DROP CONSTRAINT "journal_entry_kind_check"`,
        `ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_kind_check"
          CHECK ("kind" IN ('session-opened', 'receipt', 'session-closed', 'device-paired'))`,
      ],
    },
    {
      // Counter-receipts (storno, return) and discounts. Adding columns with constant
      // defaults touches no rows, so the append-only triggers stay intact.
      id: '0003-refunds-discounts',
      up: [
        `ALTER TABLE "receipt" ADD COLUMN "kind" varchar(10) NOT NULL DEFAULT 'sale'
          CHECK ("kind" IN ('sale', 'storno', 'return'))`,
        `ALTER TABLE "receipt" ADD COLUMN "refers_to" uuid REFERENCES "receipt" ("id")`,
        `ALTER TABLE "receipt" ADD COLUMN "reason" varchar(200)`,
        `ALTER TABLE "receipt" ADD COLUMN "discount" integer NOT NULL DEFAULT 0`,
        // The discount entered on the whole receipt (percent or amount), for exact retries.
        `ALTER TABLE "receipt" ADD COLUMN "receipt_discount" jsonb`,
        `ALTER TABLE "receipt" ADD CONSTRAINT "receipt_refund_refers"
          CHECK (("kind" = 'sale') = ("refers_to" IS NULL))`,
        `ALTER TABLE "receipt" ADD CONSTRAINT "receipt_refund_reason"
          CHECK ("kind" = 'sale' OR "reason" IS NOT NULL)`,
        // A receipt is cancelled at most once.
        `CREATE UNIQUE INDEX "receipt_one_storno" ON "receipt" ("refers_to") WHERE "kind" = 'storno'`,
        `CREATE INDEX "receipt_refers_to" ON "receipt" ("refers_to") WHERE "refers_to" IS NOT NULL`,
      ],
    },
    {
      id: '0004-receipt-copies',
      up: [
        // The seller as on the day of the receipt: copies keep it after a change of settings.
        `ALTER TABLE "receipt" ADD COLUMN "store" jsonb`,
        // Receipts sent by e-mail: who asked and when (no address); the id from the device
        // makes a retry send once, the count limits mails per receipt.
        `CREATE TABLE "receipt_email" (
          "id" uuid PRIMARY KEY,
          "receipt_id" uuid NOT NULL REFERENCES "receipt" ("id"),
          "requested_by" varchar(64) NOT NULL,
          "created_at" timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE INDEX "receipt_email_receipt" ON "receipt_email" ("receipt_id")`,
      ],
    },
  ];
}
