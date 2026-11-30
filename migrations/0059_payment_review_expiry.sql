SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."payment_status" ADD VALUE 'EXPIRED';--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "review_reason" text;