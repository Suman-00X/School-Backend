-- B13: arrears a salary revision owes for months whose payroll is already finalized, paid once by the next payroll run. A new table.
CREATE TABLE "salary_arrears" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"salary_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"from_month" text NOT NULL,
	"to_month" text NOT NULL,
	"run_id" uuid,
	"amount" numeric(12, 2),
	"paid_at" timestamp with time zone,
	CONSTRAINT "salary_arrears_months_chk" CHECK ("salary_arrears"."from_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "salary_arrears"."to_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "salary_arrears"."to_month" >= "salary_arrears"."from_month"),
	CONSTRAINT "salary_arrears_paid_chk" CHECK ("salary_arrears"."paid_at" IS NULL OR "salary_arrears"."run_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "salary_arrears" ADD CONSTRAINT "salary_arrears_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_arrears" ADD CONSTRAINT "salary_arrears_salary_id_employee_salaries_id_fk" FOREIGN KEY ("salary_id") REFERENCES "public"."employee_salaries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_arrears" ADD CONSTRAINT "salary_arrears_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_arrears" ADD CONSTRAINT "salary_arrears_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "salary_arrears_salary_uq" ON "salary_arrears" USING btree ("salary_id");--> statement-breakpoint
CREATE INDEX "salary_arrears_user_idx" ON "salary_arrears" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "salary_arrears_run_idx" ON "salary_arrears" USING btree ("run_id");