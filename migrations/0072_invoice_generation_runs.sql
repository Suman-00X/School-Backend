CREATE TYPE "public"."invoice_run_status" AS ENUM('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');--> statement-breakpoint
CREATE TABLE "invoice_generation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fee_structure_id" uuid NOT NULL,
	"academic_year_id" uuid NOT NULL,
	"status" "invoice_run_status" DEFAULT 'QUEUED' NOT NULL,
	"request" jsonb NOT NULL,
	"student_ids" jsonb NOT NULL,
	"through_date" date NOT NULL,
	"issue_date" date NOT NULL,
	"students_total" integer DEFAULT 0 NOT NULL,
	"students_done" integer DEFAULT 0 NOT NULL,
	"invoices_created" integer DEFAULT 0 NOT NULL,
	"installments_skipped" integer DEFAULT 0 NOT NULL,
	"by_plan" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"created_by" uuid,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "invoice_generation_runs" ADD CONSTRAINT "invoice_generation_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_generation_runs" ADD CONSTRAINT "invoice_generation_runs_fee_structure_id_fee_structures_id_fk" FOREIGN KEY ("fee_structure_id") REFERENCES "public"."fee_structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_generation_runs" ADD CONSTRAINT "invoice_generation_runs_academic_year_id_academic_years_id_fk" FOREIGN KEY ("academic_year_id") REFERENCES "public"."academic_years"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_generation_runs" ADD CONSTRAINT "invoice_generation_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_generation_runs_structure_idx" ON "invoice_generation_runs" USING btree ("fee_structure_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_generation_runs_one_open_uq" ON "invoice_generation_runs" USING btree ("fee_structure_id") WHERE "invoice_generation_runs"."status" IN ('QUEUED', 'RUNNING');