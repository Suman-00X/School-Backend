SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "enrollment_policies" ADD COLUMN "age_tolerance_years" integer DEFAULT 2;