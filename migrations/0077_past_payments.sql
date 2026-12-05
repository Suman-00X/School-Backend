-- AUD-031: payments made before a school moved in, kept for reference (never posted). A new table.
CREATE TABLE "past_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"student_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"receipt_number" text,
	"method" text,
	"description" text,
	"entry_key" text NOT NULL,
	CONSTRAINT "past_payments_amount_chk" CHECK ("past_payments"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "past_payments" ADD CONSTRAINT "past_payments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "past_payments" ADD CONSTRAINT "past_payments_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "past_payments_entry_uq" ON "past_payments" USING btree ("tenant_id","entry_key");--> statement-breakpoint
CREATE INDEX "past_payments_student_idx" ON "past_payments" USING btree ("student_id","paid_on");