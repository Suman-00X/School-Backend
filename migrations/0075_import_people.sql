/* AUD-031: a school's own continuous admission-number series (imports may keep old numbers),
   and teachers' department and designation (staff import). Defaults only: no rewrite. */
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."admission_number_series" AS ENUM('YEARLY', 'CONTINUOUS');--> statement-breakpoint
ALTER TABLE "enrollment_policies" ADD COLUMN "admission_number_series" "admission_number_series" DEFAULT 'YEARLY' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrollment_policies" ADD COLUMN "admission_number_prefix" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "enrollment_policies" ADD COLUMN "admission_number_width" integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE "teachers" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "teachers" ADD COLUMN "designation" text;