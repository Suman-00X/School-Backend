ALTER TYPE "public"."access_module" ADD VALUE 'helpdesk';--> statement-breakpoint
ALTER TYPE "public"."user_role" ADD VALUE 'HELPDESK_MANAGER' BEFORE 'TEACHER';--> statement-breakpoint
CREATE TABLE "helpdesk_faq_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"faq_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"helpful" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "helpdesk_faqs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"category_id" uuid,
	"audience" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_published" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "helpdesk_categories" ALTER COLUMN "first_response_hours" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk_categories" ALTER COLUMN "resolution_hours" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ALTER COLUMN "first_response_due_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk_tickets" ALTER COLUMN "resolution_due_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "helpdesk_faq_votes" ADD CONSTRAINT "helpdesk_faq_votes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faq_votes" ADD CONSTRAINT "helpdesk_faq_votes_faq_id_helpdesk_faqs_id_fk" FOREIGN KEY ("faq_id") REFERENCES "public"."helpdesk_faqs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faq_votes" ADD CONSTRAINT "helpdesk_faq_votes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faqs" ADD CONSTRAINT "helpdesk_faqs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faqs" ADD CONSTRAINT "helpdesk_faqs_category_id_helpdesk_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."helpdesk_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faqs" ADD CONSTRAINT "helpdesk_faqs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "helpdesk_faqs" ADD CONSTRAINT "helpdesk_faqs_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_faq_votes_uq" ON "helpdesk_faq_votes" USING btree ("tenant_id","faq_id","user_id") WHERE "helpdesk_faq_votes"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "helpdesk_faqs_tenant_question_uq" ON "helpdesk_faqs" USING btree ("tenant_id",lower("question")) WHERE "helpdesk_faqs"."is_active" = true;--> statement-breakpoint
CREATE INDEX "helpdesk_faqs_category_idx" ON "helpdesk_faqs" USING btree ("tenant_id","category_id");--> statement-breakpoint
/* The starting helpdesk FAQs for the school in this database (D-89), published, filed under the
   default category of that name where it exists. A school created later gets the same list from
   the app on first read (helpdesk.constants.js DEFAULT_FAQS). Answers: E-strings (\n = new line). */
INSERT INTO "helpdesk_faqs" ("tenant_id", "question", "answer", "category_id", "audience", "is_published", "published_at", "sort_order")
SELECT t."id", f.question, f.answer, c."id", f.audience, true, now(), f.sort_order
FROM "tenants" t
CROSS JOIN (VALUES
  ('How do I pay my child''s fees online?', E'Open My school, pick your child and choose Fees. Each invoice shows what is due; choose Pay to pay online, if the school takes online payments. You can also pay at the school office.\n\nThe receipt is on the same page as soon as the payment goes through.', 'Fees & payments', ARRAY['PARENT', 'STUDENT']::text[], 1),
  ('Where do I find a fee receipt?', 'Open My school, pick your child and choose Fees. Every payment in the list has a Receipt button that downloads the receipt as a PDF.', 'Fees & payments', ARRAY['PARENT', 'STUDENT']::text[], 2),
  ('I forgot my password. How do I sign in?', E'On the sign-in page choose Forgot password? and enter the email address the school has for you. You will get a link to set a new password.\n\nIf no email arrives, or the school does not have your email address, raise a ticket in Portal & login or contact the school office.', 'Portal & login', ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], 3),
  ('Where can I see my child''s bus route and stop?', 'Open My school, pick your child and choose Transport & hostel: it shows the bus route and the stop. To change the stop, raise a ticket in Transport.', 'Transport', ARRAY['PARENT', 'STUDENT']::text[], 4),
  ('How do I tell the school my child will be absent?', 'Open My school, pick your child and choose Leave, then Apply for leave. The class teacher approves it, and the absence is excused.', 'Academics', ARRAY['PARENT']::text[], 5),
  ('Where do I find my payslips and leave balance?', 'Open My school: My payslips has every payslip as a PDF, and My leave shows your leave balances and requests.', 'HR & payroll', ARRAY['TEACHER', 'STAFF']::text[], 6),
  ('Can I raise a complaint without giving my name?', 'Yes, in the categories that allow it (such as Staff conduct and Bullying & safety): tick Stay anonymous when you raise the ticket. The people handling it never see who raised it; you still follow it and reply as usual. An anonymous ticket can''t name a student.', NULL, ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], 7),
  ('What happens after I raise a ticket?', 'The team for its category picks it up and replies on the ticket; you get a notification each time. When it is resolved you can rate how it went, or reopen it within 7 days if the problem is not solved.', NULL, ARRAY['PARENT', 'STUDENT', 'TEACHER', 'STAFF']::text[], 8)
) AS f(question, answer, category, audience, sort_order)
LEFT JOIN "helpdesk_categories" c ON c."tenant_id" = t."id" AND c."name" = f.category AND c."is_active"
WHERE NOT EXISTS (SELECT 1 FROM "helpdesk_faqs" h WHERE h."tenant_id" = t."id");
