CREATE TYPE "public"."behaviour_category_polarity" AS ENUM('POSITIVE', 'NEGATIVE', 'NEUTRAL');--> statement-breakpoint
CREATE TYPE "public"."behaviour_follow_up_status" AS ENUM('OPEN', 'DONE', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."behaviour_remark_severity" AS ENUM('LOW', 'MODERATE', 'HIGH', 'CRITICAL');--> statement-breakpoint
CREATE TABLE "behaviour_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"key" text,
	"label" text NOT NULL,
	"description" text,
	"polarity" "behaviour_category_polarity" DEFAULT 'NEUTRAL' NOT NULL,
	"default_points" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"deactivated_at" timestamp with time zone,
	CONSTRAINT "behaviour_categories_points_chk" CHECK ("behaviour_categories"."default_points" BETWEEN 0 AND 50)
);
--> statement-breakpoint
CREATE TABLE "behaviour_follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"academic_year_id" uuid NOT NULL,
	"remark_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"note" text,
	"assigned_to" uuid NOT NULL,
	"due_date" date,
	"status" "behaviour_follow_up_status" DEFAULT 'OPEN' NOT NULL,
	"outcome" text,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"shared_with_family" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "behaviour_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"academic_year_id" uuid NOT NULL,
	"remark_id" uuid NOT NULL,
	"body" text NOT NULL,
	"written_by" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD COLUMN "severity" "behaviour_remark_severity";--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD COLUMN "points" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD COLUMN "staff_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "behaviour_categories" ADD CONSTRAINT "behaviour_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_academic_year_id_academic_years_id_fk" FOREIGN KEY ("academic_year_id") REFERENCES "public"."academic_years"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_remark_id_behaviour_remarks_id_fk" FOREIGN KEY ("remark_id") REFERENCES "public"."behaviour_remarks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_follow_ups" ADD CONSTRAINT "behaviour_follow_ups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_notes" ADD CONSTRAINT "behaviour_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_notes" ADD CONSTRAINT "behaviour_notes_academic_year_id_academic_years_id_fk" FOREIGN KEY ("academic_year_id") REFERENCES "public"."academic_years"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_notes" ADD CONSTRAINT "behaviour_notes_remark_id_behaviour_remarks_id_fk" FOREIGN KEY ("remark_id") REFERENCES "public"."behaviour_remarks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "behaviour_notes" ADD CONSTRAINT "behaviour_notes_written_by_users_id_fk" FOREIGN KEY ("written_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "behaviour_categories_label_uq" ON "behaviour_categories" USING btree ("tenant_id",lower("label")) WHERE "behaviour_categories"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "behaviour_categories_key_uq" ON "behaviour_categories" USING btree ("tenant_id","key");--> statement-breakpoint
CREATE INDEX "behaviour_categories_order_idx" ON "behaviour_categories" USING btree ("tenant_id","sort_order");--> statement-breakpoint
CREATE INDEX "behaviour_follow_ups_remark_idx" ON "behaviour_follow_ups" USING btree ("tenant_id","remark_id");--> statement-breakpoint
CREATE INDEX "behaviour_follow_ups_assignee_idx" ON "behaviour_follow_ups" USING btree ("tenant_id","assigned_to","status");--> statement-breakpoint
CREATE INDEX "behaviour_follow_ups_student_idx" ON "behaviour_follow_ups" USING btree ("tenant_id","student_id");--> statement-breakpoint
CREATE INDEX "behaviour_notes_remark_idx" ON "behaviour_notes" USING btree ("tenant_id","remark_id","created_at");--> statement-breakpoint
/* Every school starts with the ten categories it had (D-81), now its own to edit (D-88);
   a new school gets them on first use */
INSERT INTO "behaviour_categories" ("tenant_id", "key", "label", "polarity", "default_points", "sort_order")
SELECT t."id", v."key", v."label", v."polarity", v."default_points", v."sort_order"
FROM "tenants" t
CROSS JOIN (VALUES
  ('DISCIPLINE', 'Discipline', 'NEUTRAL'::behaviour_category_polarity, 2, 10),
  ('PUNCTUALITY', 'Punctuality', 'NEUTRAL'::behaviour_category_polarity, 1, 20),
  ('UNIFORM', 'Uniform & grooming', 'NEUTRAL'::behaviour_category_polarity, 1, 30),
  ('CLASSWORK', 'Classwork & homework', 'NEUTRAL'::behaviour_category_polarity, 2, 40),
  ('PARTICIPATION', 'Participation', 'NEUTRAL'::behaviour_category_polarity, 2, 50),
  ('RESPECT', 'Respect & manners', 'NEUTRAL'::behaviour_category_polarity, 2, 60),
  ('KINDNESS', 'Kindness & teamwork', 'POSITIVE'::behaviour_category_polarity, 3, 70),
  ('LEADERSHIP', 'Leadership', 'POSITIVE'::behaviour_category_polarity, 3, 80),
  ('SAFETY', 'Safety', 'NEUTRAL'::behaviour_category_polarity, 3, 90),
  ('OTHER', 'Other', 'NEUTRAL'::behaviour_category_polarity, 1, 100)
) AS v("key", "label", "polarity", "default_points", "sort_order")
ON CONFLICT DO NOTHING;--> statement-breakpoint
/* Existing entries, archived years too: their category, a severity for concerns (moderate)
   and incidents (high), and the category's points earned or lost */
ALTER TABLE "behaviour_remarks" DISABLE TRIGGER "behaviour_remarks_archive_guard";--> statement-breakpoint
UPDATE "behaviour_remarks" r SET "category_id" = c."id"
FROM "behaviour_categories" c
WHERE c."tenant_id" = r."tenant_id" AND c."key" = r."category";--> statement-breakpoint
UPDATE "behaviour_remarks" r SET "category_id" = c."id"
FROM "behaviour_categories" c
WHERE r."category_id" IS NULL AND c."tenant_id" = r."tenant_id" AND c."key" = 'OTHER';--> statement-breakpoint
UPDATE "behaviour_remarks" r SET
  "severity" = CASE r."kind" WHEN 'CONCERN' THEN 'MODERATE'::behaviour_remark_severity WHEN 'INCIDENT' THEN 'HIGH'::behaviour_remark_severity END,
  "points" = CASE r."kind" WHEN 'APPRECIATION' THEN c."default_points" WHEN 'NOTE' THEN 0 ELSE -c."default_points" END
FROM "behaviour_categories" c
WHERE c."id" = r."category_id";--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ENABLE TRIGGER "behaviour_remarks_archive_guard";--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ALTER COLUMN "category_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "behaviour_remarks" DROP COLUMN "category";--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD CONSTRAINT "behaviour_remarks_category_id_behaviour_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."behaviour_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "behaviour_remarks_category_idx" ON "behaviour_remarks" USING btree ("tenant_id","category_id");--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD CONSTRAINT "behaviour_remarks_severity_chk" CHECK (("behaviour_remarks"."kind" IN ('CONCERN', 'INCIDENT')) = ("behaviour_remarks"."severity" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "behaviour_remarks" ADD CONSTRAINT "behaviour_remarks_points_chk" CHECK (CASE "behaviour_remarks"."kind" WHEN 'APPRECIATION' THEN "behaviour_remarks"."points" BETWEEN 0 AND 50 WHEN 'NOTE' THEN "behaviour_remarks"."points" = 0 ELSE "behaviour_remarks"."points" BETWEEN -50 AND 0 END);--> statement-breakpoint
/* Archived years are read-only (0004): their follow-ups and notes are history */
CREATE TRIGGER behaviour_follow_ups_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON behaviour_follow_ups
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_rows();--> statement-breakpoint
CREATE TRIGGER behaviour_notes_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON behaviour_notes
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_rows();
