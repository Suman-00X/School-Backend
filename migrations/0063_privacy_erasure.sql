SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."erasure_reason" AS ENUM('DATA_PRINCIPAL_REQUEST', 'CONSENT_WITHDRAWN', 'PURPOSE_SERVED', 'SCHOOL_POLICY', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."erasure_status" AS ENUM('COMPLETED', 'PARTIAL');--> statement-breakpoint
CREATE TYPE "public"."erasure_subject_type" AS ENUM('STUDENT', 'PARENT', 'TEACHER', 'STAFF');--> statement-breakpoint
CREATE TYPE "public"."statutory_record_kind" AS ENUM('ADMISSION_REGISTER', 'EMPLOYMENT_RECORD');--> statement-breakpoint
CREATE TABLE "privacy_erasures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"subject_type" "erasure_subject_type" NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_user_id" uuid NOT NULL,
	"subject_code" text NOT NULL,
	"reason" "erasure_reason" NOT NULL,
	"reference" text,
	"status" "erasure_status" NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"failed_steps" text[] DEFAULT '{}'::text[] NOT NULL,
	"via_erasure_id" uuid,
	"statutory_record_id" uuid,
	"performed_by" uuid NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "statutory_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" "statutory_record_kind" NOT NULL,
	"subject_type" "erasure_subject_type" NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_code" text NOT NULL,
	"payload" text NOT NULL,
	"retain_until" date NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "erased_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "privacy_erasures" ADD CONSTRAINT "privacy_erasures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_erasures" ADD CONSTRAINT "privacy_erasures_statutory_record_id_statutory_records_id_fk" FOREIGN KEY ("statutory_record_id") REFERENCES "public"."statutory_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_erasures" ADD CONSTRAINT "privacy_erasures_performed_by_users_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_records" ADD CONSTRAINT "statutory_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_records" ADD CONSTRAINT "statutory_records_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "privacy_erasures_subject_idx" ON "privacy_erasures" USING btree ("tenant_id","subject_id");--> statement-breakpoint
CREATE INDEX "privacy_erasures_created_idx" ON "privacy_erasures" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "statutory_records_subject_idx" ON "statutory_records" USING btree ("tenant_id","subject_id");--> statement-breakpoint
CREATE INDEX "statutory_records_retain_idx" ON "statutory_records" USING btree ("tenant_id","retain_until");