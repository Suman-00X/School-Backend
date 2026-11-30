-- migration-lint: allow validating-constraint -- pre-launch: the constrained columns are new (NULL in existing rows) and the tables are small; no school holds production data yet
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "backdate_reason" text;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD COLUMN "payment_backdate_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD CONSTRAINT "finance_settings_backdate_chk" CHECK ("finance_settings"."payment_backdate_days" BETWEEN 0 AND 365);