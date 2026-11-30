SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."consent_channel" AS ENUM('ADMISSION_FORM', 'PAPER_FORM', 'PORTAL', 'OFFICE', 'IMPORT', 'LEGACY_DATE');--> statement-breakpoint
CREATE TYPE "public"."consent_purpose" AS ENUM('CORE_EDUCATION', 'PHOTO_INTERNAL', 'PHOTO_PUBLICITY', 'MESSAGES_SMS', 'MESSAGES_WHATSAPP', 'MESSAGES_EMAIL', 'GOV_UDISE', 'GOV_APAAR');--> statement-breakpoint
CREATE TYPE "public"."consent_status" AS ENUM('GIVEN', 'REFUSED', 'WITHDRAWN');--> statement-breakpoint
CREATE TYPE "public"."privacy_notice_status" AS ENUM('DRAFT', 'PUBLISHED');--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"student_id" uuid NOT NULL,
	"purpose" "consent_purpose" NOT NULL,
	"status" "consent_status" NOT NULL,
	"given_by_parent_id" uuid,
	"notice_id" uuid,
	"notice_version" integer,
	"channel" "consent_channel" NOT NULL,
	"evidence_file_id" text,
	"recorded_by" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_notice_acknowledgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notice_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "privacy_notice_status" DEFAULT 'DRAFT' NOT NULL,
	"version" integer,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"from_template" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"created_by" uuid,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "government_export_requires_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "require_admission_consent" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_given_by_parent_id_parents_id_fk" FOREIGN KEY ("given_by_parent_id") REFERENCES "public"."parents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_notice_id_privacy_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."privacy_notices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notice_acknowledgements" ADD CONSTRAINT "privacy_notice_acknowledgements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notice_acknowledgements" ADD CONSTRAINT "privacy_notice_acknowledgements_notice_id_privacy_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."privacy_notices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notice_acknowledgements" ADD CONSTRAINT "privacy_notice_acknowledgements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notices" ADD CONSTRAINT "privacy_notices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notices" ADD CONSTRAINT "privacy_notices_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notices" ADD CONSTRAINT "privacy_notices_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_notices" ADD CONSTRAINT "privacy_notices_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consent_records_student_idx" ON "consent_records" USING btree ("tenant_id","student_id","purpose","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "privacy_notice_ack_uq" ON "privacy_notice_acknowledgements" USING btree ("notice_id","user_id");--> statement-breakpoint
CREATE INDEX "privacy_notice_ack_user_idx" ON "privacy_notice_acknowledgements" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "privacy_notices_version_uq" ON "privacy_notices" USING btree ("tenant_id","version") WHERE "privacy_notices"."version" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "privacy_notices_status_idx" ON "privacy_notices" USING btree ("tenant_id","status");