/* AUD-031, AUD-032: invoices that are not a fee structure's installment (ad hoc charges,
   opening balances, arrears carried forward), lines that carry previous dues, and the
   CARRIED_FORWARD status. Existing rows are STRUCTURE invoices with FEE lines (defaults). */
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- migration-lint: allow index-not-concurrent, validating-constraint -- pre-launch: invoices are one school's bills (thousands of rows); the new columns are NULL or defaulted in existing rows, so the keys and checks hold and build in well under a second
CREATE TYPE "public"."invoice_kind" AS ENUM('STRUCTURE', 'AD_HOC', 'OPENING_BALANCE', 'ARREARS');--> statement-breakpoint
CREATE TYPE "public"."invoice_line_type" AS ENUM('FEE', 'OPENING_BALANCE', 'PREVIOUS_DUES');--> statement-breakpoint
ALTER TYPE "public"."invoice_status" ADD VALUE 'CARRIED_FORWARD';--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "fee_structure_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "installment_plan_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "plan_installment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "line_type" "invoice_line_type" DEFAULT 'FEE' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD COLUMN "carried_from_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "kind" "invoice_kind" DEFAULT 'STRUCTURE' NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "source_key" text;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "carried_forward_to_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_carried_from_invoice_id_invoices_id_fk" FOREIGN KEY ("carried_from_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_carried_forward_to_invoice_id_invoices_id_fk" FOREIGN KEY ("carried_forward_to_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_lines_carried_from_idx" ON "invoice_lines" USING btree ("carried_from_invoice_id") WHERE "invoice_lines"."carried_from_invoice_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_source_key_uq" ON "invoices" USING btree ("tenant_id","source_key") WHERE "invoices"."source_key" IS NOT NULL AND "invoices"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_opening_balance_uq" ON "invoices" USING btree ("student_id","academic_year_id") WHERE "invoices"."kind" = 'OPENING_BALANCE' AND "invoices"."status" <> 'CANCELLED';--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_structure_chk" CHECK (("invoices"."kind" = 'STRUCTURE') = ("invoices"."fee_structure_id" IS NOT NULL AND "invoices"."installment_plan_id" IS NOT NULL AND "invoices"."plan_installment_id" IS NOT NULL));