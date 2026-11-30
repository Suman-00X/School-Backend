SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."purge_trigger" AS ENUM('SCHEDULE', 'MANUAL');--> statement-breakpoint
CREATE TABLE "retention_purge_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"data_class" text NOT NULL,
	"days" integer NOT NULL,
	"cutoff" timestamp with time zone NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"error" text,
	"trigger" "purge_trigger" NOT NULL,
	"triggered_by" uuid
);
--> statement-breakpoint
CREATE TABLE "privacy_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retention" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "optional_data_purged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "retention_purge_runs" ADD CONSTRAINT "retention_purge_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retention_purge_runs" ADD CONSTRAINT "retention_purge_runs_triggered_by_users_id_fk" FOREIGN KEY ("triggered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD CONSTRAINT "privacy_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD CONSTRAINT "privacy_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "retention_purge_runs_tenant_created_idx" ON "retention_purge_runs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "privacy_settings_tenant_uq" ON "privacy_settings" USING btree ("tenant_id");