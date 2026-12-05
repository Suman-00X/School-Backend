-- AUD-033: per-school SMS/WhatsApp senders, DLT template registrations and fallback order, and
-- users.phone_e164 (the phone as an Indian mobile number in E.164, what SMS and WhatsApp use).
-- phone_e164 is a stored generated column: adding it rewrites users once (a school's users table
-- is small: thousands of rows).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."message_template_channel" AS ENUM('SMS', 'WHATSAPP');--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel" "message_template_channel" NOT NULL,
	"template_key" text NOT NULL,
	"dlt_template_id" text,
	"provider_template_id" text,
	"whatsapp_name" text,
	"whatsapp_language" text,
	"updated_by" uuid
);
--> statement-breakpoint
CREATE TABLE "messaging_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sms_own_sender" boolean DEFAULT false NOT NULL,
	"sms_sender_id" text,
	"sms_entity_id" text,
	"sms_school_name" text,
	"whatsapp_own_number" boolean DEFAULT false NOT NULL,
	"whatsapp_phone_number_id" text,
	"whatsapp_access_token" text,
	"email_from_name" text,
	"email_reply_to" text,
	"routes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_e164" text GENERATED ALWAYS AS (CASE
  WHEN regexp_replace(phone, '[[:space:]().-]', '', 'g') ~ '^[+]91[6-9][0-9]{9}$' THEN regexp_replace(phone, '[[:space:]().-]', '', 'g')
  WHEN regexp_replace(phone, '[[:space:]().-]', '', 'g') ~ '^91[6-9][0-9]{9}$' THEN '+' || regexp_replace(phone, '[[:space:]().-]', '', 'g')
  WHEN regexp_replace(phone, '[[:space:]().-]', '', 'g') ~ '^0?[6-9][0-9]{9}$' THEN '+91' || right(regexp_replace(phone, '[[:space:]().-]', '', 'g'), 10)
END) STORED;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_settings" ADD CONSTRAINT "messaging_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messaging_settings" ADD CONSTRAINT "messaging_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_tenant_channel_key_uq" ON "message_templates" USING btree ("tenant_id","channel","template_key");--> statement-breakpoint
CREATE UNIQUE INDEX "messaging_settings_tenant_uq" ON "messaging_settings" USING btree ("tenant_id");--> statement-breakpoint
-- migration-lint: allow index-not-concurrent -- phone_e164 was just computed; a school's users table is small (thousands of rows)
CREATE INDEX "users_tenant_phone_e164_idx" ON "users" USING btree ("tenant_id","phone_e164");