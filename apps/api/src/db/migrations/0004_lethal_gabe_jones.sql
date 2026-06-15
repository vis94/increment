-- Expand/contract: add nullable, backfill authored capacity from any existing live inventory
-- (pre-existing ticket types were seeded straight into ticket_inventory), then enforce NOT NULL.
-- No-op on a fresh DB (0 rows).
ALTER TABLE "ticket_types" ADD COLUMN "quantity_total" integer;--> statement-breakpoint
UPDATE "ticket_types" SET "quantity_total" = COALESCE((SELECT "total" FROM "ticket_inventory" WHERE "ticket_inventory"."ticket_type_id" = "ticket_types"."id"), 0) WHERE "quantity_total" IS NULL;--> statement-breakpoint
ALTER TABLE "ticket_types" ALTER COLUMN "quantity_total" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_price_nonneg" CHECK ("ticket_types"."price_cents" >= 0);--> statement-breakpoint
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_qty_nonneg" CHECK ("ticket_types"."quantity_total" >= 0);