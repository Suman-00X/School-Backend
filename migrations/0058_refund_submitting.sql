-- migration-lint: allow validating-constraint -- pre-launch: the constrained columns are new (NULL in existing rows) and the tables are small; no school holds production data yet
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "public"."refund_status" ADD VALUE 'SUBMITTING';--> statement-breakpoint
ALTER TABLE "payment_refunds" DROP CONSTRAINT "payment_refunds_gateway_chk";--> statement-breakpoint
ALTER TABLE "payment_refunds" DROP CONSTRAINT "payment_refunds_number_chk";--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD COLUMN "gateway_error" text;--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_gateway_chk" CHECK ("payment_refunds"."method" <> 'ORIGINAL' OR "payment_refunds"."status"::text IN ('REQUESTED', 'REJECTED', 'SUBMITTING') OR "payment_refunds"."gateway_refund_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payment_refunds" ADD CONSTRAINT "payment_refunds_number_chk" CHECK (("payment_refunds"."refund_number" IS NULL) = ("payment_refunds"."status"::text IN ('REQUESTED', 'REJECTED', 'SUBMITTING')));