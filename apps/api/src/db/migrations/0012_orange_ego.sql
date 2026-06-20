CREATE TYPE "public"."gender" AS ENUM('FEMALE', 'MALE', 'NONBINARY', 'OTHER', 'PREFER_NOT_TO_SAY');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "date_of_birth" date;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "gender" "gender";