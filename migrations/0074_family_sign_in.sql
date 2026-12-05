-- AUD-013: email optional for students and parents (staff keep one: users_staff_email_chk),
-- school-issued usernames, first sign-in slips (auth token purpose FIRST_SIGN_IN), and a
-- student's own sign-in per class, per student and by the parents' consent (STUDENT_LOGIN).
-- Every existing user has an email, so the check validates without a failure.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."student_login_mode" AS ENUM('CLASS', 'ALLOWED', 'NONE');--> statement-breakpoint
ALTER TYPE "public"."auth_token_purpose" ADD VALUE IF NOT EXISTS 'FIRST_SIGN_IN';--> statement-breakpoint
ALTER TYPE "public"."consent_purpose" ADD VALUE IF NOT EXISTS 'STUDENT_LOGIN';--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN "student_login" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "student_login_needs_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "username" text;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "student_login" "student_login_mode" DEFAULT 'CLASS' NOT NULL;--> statement-breakpoint
-- migration-lint: allow index-not-concurrent -- username is a new column (all NULL); a school's users table is small (thousands of rows)
CREATE UNIQUE INDEX "users_tenant_username_uq" ON "users" USING btree ("tenant_id","username");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_staff_email_chk" CHECK ("users"."email" IS NOT NULL OR "users"."role" IN ('STUDENT', 'PARENT')) NOT VALID;--> statement-breakpoint
ALTER TABLE "users" VALIDATE CONSTRAINT "users_staff_email_chk";