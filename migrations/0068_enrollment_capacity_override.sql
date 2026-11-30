SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "student_enrollments" ADD COLUMN "capacity_override_reason" text;--> statement-breakpoint
ALTER TABLE "student_enrollments" ADD COLUMN "capacity_overridden_by" uuid;--> statement-breakpoint
ALTER TABLE "student_enrollments" ADD COLUMN "capacity_overridden_at" timestamp with time zone;