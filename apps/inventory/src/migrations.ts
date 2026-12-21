import { messagingSchema } from '@zero7/messaging';
import type { Migration } from '@zero7/service-kit';

/** Schema of the inventory database (ADR-0003: only through migrations). */
export function migrations(schema: string): Migration[] {
  return [
    {
      id: '0001-stock',
      up: [
        `CREATE TABLE "stock_level" (
          "variant_id" varchar(64) NOT NULL,
          "location" varchar(20) NOT NULL CHECK ("location" IN ('shop', 'storeroom')),
          "on_hand" integer NOT NULL DEFAULT 0,
          "updated_at" timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY ("variant_id", "location")
        )`,
        `CREATE TABLE "variant" (
          "variant_id" varchar(64) PRIMARY KEY,
          "sku" varchar(255) NOT NULL,
          "average_cost" integer CHECK ("average_cost" >= 0),
          "last_cost" integer CHECK ("last_cost" >= 0),
          "min_stock" integer CHECK ("min_stock" >= 0),
          "supplier" varchar(200),
          -- Increases with every booking; consumers drop stock snapshots older than the last one.
          "revision" bigint NOT NULL DEFAULT 0,
          "updated_at" timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE TABLE "stock_movement" (
          "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          "variant_id" varchar(64) NOT NULL,
          "location" varchar(20) NOT NULL CHECK ("location" IN ('shop', 'storeroom')),
          "type" varchar(20) NOT NULL CHECK ("type" IN ('receipt', 'transfer-out', 'transfer-in', 'correction', 'stocktake', 'sale', 'return')),
          "reason" varchar(20) CHECK ("reason" IN ('damage', 'theft', 'sample', 'miscount', 'other')),
          "quantity" integer NOT NULL CHECK ("quantity" <> 0),
          "on_hand_after" integer NOT NULL,
          "unit_cost" integer CHECK ("unit_cost" >= 0),
          "reference" varchar(100),
          "comment" text,
          "staff_user_id" varchar(64),
          "created_at" timestamptz NOT NULL DEFAULT now()
        )`,
        `CREATE INDEX "stock_movement_variant" ON "stock_movement" ("variant_id", "created_at")`,
        `CREATE INDEX "stock_movement_reference" ON "stock_movement" ("reference")`,
        // The journal is append-only: corrections are counter-bookings.
        `CREATE FUNCTION "stock_movement_append_only"() RETURNS trigger AS $$
          BEGIN RAISE EXCEPTION 'stock_movement is append-only: % is not allowed', TG_OP; END;
        $$ LANGUAGE plpgsql`,
        `CREATE TRIGGER "stock_movement_no_update_delete" BEFORE UPDATE OR DELETE ON "stock_movement"
          FOR EACH ROW EXECUTE FUNCTION "stock_movement_append_only"()`,
        `CREATE TRIGGER "stock_movement_no_truncate" BEFORE TRUNCATE ON "stock_movement"
          FOR EACH STATEMENT EXECUTE FUNCTION "stock_movement_append_only"()`,
        ...messagingSchema(schema).up,
      ],
    },
    {
      // Opening stock: the starting quantities of a variant, imported once (zero7ctl stock import).
      id: '0002-opening-stock',
      up: [
        `ALTER TABLE "stock_movement" DROP CONSTRAINT "stock_movement_type_check"`,
        `ALTER TABLE "stock_movement" ADD CONSTRAINT "stock_movement_type_check" CHECK ("type" IN
          ('opening', 'receipt', 'transfer-out', 'transfer-in', 'correction', 'stocktake', 'sale', 'return'))`,
      ],
    },
    {
      // Running total of booked online-order units per variant (commerce stock mirror).
      id: '0003-online-sold',
      up: [`ALTER TABLE "variant" ADD COLUMN "online_sold" bigint NOT NULL DEFAULT 0`],
    },
    {
      // Request ids of staff bookings: a retried request returns the first booking.
      id: '0004-stock-request',
      up: [
        `CREATE TABLE "stock_request" (
          "id" uuid PRIMARY KEY,
          "fingerprint" char(64) NOT NULL,
          "result" jsonb NOT NULL,
          "created_at" timestamptz NOT NULL DEFAULT now()
        )`,
      ],
    },
    {
      // Stocktakes (spec 5.6): scope, counts with the expected stock at counting time.
      id: '0005-stocktake',
      up: [
        `CREATE TABLE "stocktake" (
          "id" uuid PRIMARY KEY,
          "reference" varchar(100) NOT NULL,
          "kind" varchar(10) NOT NULL CHECK ("kind" IN ('partial', 'full')),
          "status" varchar(10) NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'closed', 'cancelled')),
          "opened_by" varchar(100),
          "opened_at" timestamptz NOT NULL DEFAULT now(),
          "closed_by" varchar(100),
          "closed_at" timestamptz
        )`,
        `CREATE UNIQUE INDEX "stocktake_one_open_full" ON "stocktake" ("kind") WHERE "status" = 'open' AND "kind" = 'full'`,
        `CREATE TABLE "stocktake_item" (
          "stocktake_id" uuid NOT NULL REFERENCES "stocktake" ("id"),
          "variant_id" varchar(20) NOT NULL,
          "location" varchar(20) NOT NULL CHECK ("location" IN ('shop', 'storeroom')),
          "sku" varchar(255) NOT NULL,
          "counted" integer CHECK ("counted" >= 0),
          "expected" integer,
          "counted_by" varchar(100),
          "counted_at" timestamptz,
          PRIMARY KEY ("stocktake_id", "variant_id", "location")
        )`,
      ],
    },
    {
      // Stocktake list (spec 5.6): the average purchase price at closing values the list, so it
      // stays the same when later receipts move the average.
      id: '0006-stocktake-cost',
      up: [
        `ALTER TABLE "stocktake_item" ADD COLUMN "closing_cost" integer CHECK ("closing_cost" >= 0)`,
      ],
    },
    {
      // Every count checks whether another open stocktake counts the same variant there.
      id: '0007-stocktake-item-variant',
      up: [`CREATE INDEX "stocktake_item_variant" ON "stocktake_item" ("variant_id", "location")`],
    },
  ];
}
