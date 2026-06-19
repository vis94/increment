ALTER TABLE "events" ADD COLUMN "refund_policy" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "info_sections" jsonb DEFAULT '[]'::jsonb NOT NULL;