CREATE TYPE "public"."helpdesk_raiser_group" AS ENUM('PARENT', 'STUDENT', 'TEACHER', 'STAFF');--> statement-breakpoint
CREATE TYPE "public"."helpdesk_ticket_priority" AS ENUM('LOW', 'MEDIUM', 'HIGH', 'URGENT');--> statement-breakpoint
CREATE TYPE "public"."helpdesk_ticket_status" AS ENUM('OPEN', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED', 'REOPENED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."helpdesk_ticket_type" AS ENUM('QUERY', 'REQUEST', 'COMPLAINT', 'GRIEVANCE', 'SUGGESTION');--> statement-breakpoint
CREATE TABLE "helpdesk_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"raiser_groups" text[] DEFAULT '{}'::text[] NOT NULL,
	"allow_anonymous" boolean DEFAULT false NOT NULL,
	"first_response_hours" integer NOT NULL,
	"resolution_hours" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	CONSTRAINT "helpdesk_categories_hours_chk" CHECK ("helpdesk_categories"."first_response_hours" > 0 AND "helpdesk_categories"."resolution_hours" >= "helpdesk_categories"."first_response_hours")
);
--> statement-breakpoint
CREATE TABLE "helpdesk_category_handlers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"category_id" uuid NOT NULL,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "helpdesk_ticket_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid,
	"by_raiser" boolean DEFAULT false NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "helpdesk_ticket_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"by_raiser" boolean DEFAULT false NOT NULL,
	"is_internal" boolean DEFAULT false NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "helpdesk_ticket_messages_internal_chk" CHECK (NOT ("helpdesk_ticket_messages"."by_raiser" AND "helpdesk_ticket_messages"."is_internal"))
);
--> statement-breakpoint
CREATE TABLE "helpdesk_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ticket_number" text NOT NULL,
	"type" "helpdesk_ticket_type" NOT NULL,
	"category_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"description" text NOT NULL,
	"priority" "helpdesk_ticket_priority" DEFAULT 'MEDIUM' NOT NULL,
	"status" "helpdesk_ticket_status" DEFAULT 'OPEN' NOT NULL,
	"raised_by" uuid NOT NULL,
	"raiser_group" "helpdesk_raiser_group" NOT NULL,
	"is_anonymous" boolean DEFAULT false NOT NULL,
	"student_id" uuid,
	"assignee_id" uuid,
	"assigned_at" timestamp with time zone,
	"first_response_due_at" timestamp with time zone NOT NULL,
	"resolution_due_at" timestamp with time zone NOT NULL,
	"first_responded_at" timestamp with time zone,
	"on_hold_since" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"rating" integer,
	"rating_comment" text,
	"rated_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "helpdesk_tickets_rating_chk" CHECK ("helpdesk_tickets"."rating" IS NULL OR "helpdesk_tickets"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "helpdesk_tickets_resolution_chk" CHECK ("helpdesk_tickets"."status" <> 'RESOLVED' OR ("helpdesk_tickets"."resolved_at" IS NOT NULL AND "helpdesk_tickets"."resolution_note" IS NOT NULL)),
	CONSTRAINT "helpdesk_tickets_anonymous_student_chk" CHECK (NOT "helpdesk_tickets"."is_anonymous" OR "helpdesk_tickets"."student_id" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "helpdesk_categories" ADD CONSTRAINT "helpdesk_categories_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_category_handlers" ADD CONSTRAINT "helpdesk_category_handlers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_category_handlers" ADD CONSTRAINT "helpdesk_category_handlers_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_category_handlers" ADD CONSTRAINT "helpdesk_category_handlers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_events" ADD CONSTRAINT "helpdesk_ticket_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_events" ADD CONSTRAINT "helpdesk_ticket_events_ticket_id_helpdesk_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."helpdesk_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_events" ADD CONSTRAINT "helpdesk_ticket_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_messages" ADD CONSTRAINT "helpdesk_ticket_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_messages" ADD CONSTRAINT "helpdesk_ticket_messages_ticket_id_helpdesk_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."helpdesk_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_ticket_messages" ADD CONSTRAINT "helpdesk_ticket_messages_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_raised_by_users_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ADD CONSTRAINT "helpdesk_tickets_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_categories_tenant_name_uq" ON "helpdesk_categories" USING btree ("tenant_id",lower("name")) WHERE "helpdesk_categories"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_category_handlers_uq" ON "helpdesk_category_handlers" USING btree ("tenant_id","category_id","user_id") WHERE "helpdesk_category_handlers"."is_active" = true;--> statement-breakpoint
CREATE INDEX "helpdesk_category_handlers_user_idx" ON "helpdesk_category_handlers" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "helpdesk_ticket_events_ticket_idx" ON "helpdesk_ticket_events" USING btree ("tenant_id","ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "helpdesk_ticket_messages_ticket_idx" ON "helpdesk_ticket_messages" USING btree ("tenant_id","ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_tickets_tenant_number_uq" ON "helpdesk_tickets" USING btree ("tenant_id","ticket_number");--> statement-breakpoint
CREATE INDEX "helpdesk_tickets_raiser_idx" ON "helpdesk_tickets" USING btree ("tenant_id","raised_by","created_at");--> statement-breakpoint
CREATE INDEX "helpdesk_tickets_category_idx" ON "helpdesk_tickets" USING btree ("tenant_id","category_id","status");--> statement-breakpoint
CREATE INDEX "helpdesk_tickets_assignee_idx" ON "helpdesk_tickets" USING btree ("tenant_id","assignee_id","status");--> statement-breakpoint
CREATE INDEX "helpdesk_tickets_resolved_idx" ON "helpdesk_tickets" USING btree ("tenant_id","status","resolved_at");--> statement-breakpoint
/* The starting helpdesk categories for the school in this database (D-89). A school created
   later gets the same list from the app on first use (helpdesk.constants.js DEFAULT_CATEGORIES). */
INSERT INTO "helpdesk_categories" ("tenant_id", "name", "description", "raiser_groups", "allow_anonymous", "first_response_hours", "resolution_hours", "sort_order")
SELECT t."id", c.name, c.description, c.raiser_groups, c.allow_anonymous, c.first_response_hours, c.resolution_hours, c.sort_order
FROM "tenants" t
CROSS JOIN (VALUES
  ('Fees & payments', 'Invoices, payments, receipts, refunds and concessions', ARRAY['PARENT', 'STUDENT']::text[], false, 24, 72, 1),
  ('Transport', 'Bus routes, stops, timings and drivers', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], false, 24, 72, 2),
  ('Academics', 'Classes, homework, teaching and the timetable', ARRAY['PARENT', 'STUDENT']::text[], false, 24, 120, 3),
  ('Exams & results', 'Exam schedules, marks, report cards and admit cards', ARRAY['PARENT', 'STUDENT']::text[], false, 24, 72, 4),
  ('Hostel', 'Rooms, mess and hostel life', ARRAY['PARENT', 'STUDENT']::text[], false, 24, 72, 5),
  ('Facilities & maintenance', 'Classrooms, washrooms, water, electricity and repairs', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], false, 24, 120, 6),
  ('Portal & login', 'Signing in, passwords and problems with the app', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], false, 8, 48, 7),
  ('Staff conduct', 'Concerns about how a member of staff behaved', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], true, 24, 168, 8),
  ('Bullying & safety', 'Bullying, harassment or anything that makes a child feel unsafe', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], true, 4, 72, 9),
  ('HR & payroll', 'Salary, payslips, leave balances and other HR matters', ARRAY['TEACHER', 'STAFF']::text[], false, 24, 120, 10),
  ('Other', 'Anything that fits no other category', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], false, 48, 168, 11)
) AS c(name, description, raiser_groups, allow_anonymous, first_response_hours, resolution_hours, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM "helpdesk_categories" h WHERE h."tenant_id" = t."id");
