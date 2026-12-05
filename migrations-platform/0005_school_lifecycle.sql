SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."school_export_status" AS ENUM('QUEUED', 'RUNNING', 'READY', 'FAILED', 'EXPIRED');--> statement-breakpoint
CREATE TABLE "platform_tenant_tombstones" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"school_created_at" timestamp with time zone,
	"deletion_requested_at" timestamp with time zone,
	"deletion_requested_by" text,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"export_id" uuid,
	"export_overridden" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_school_exports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"school_code" text NOT NULL,
	"status" "school_export_status" DEFAULT 'QUEUED' NOT NULL,
	"requested_by" text,
	"storage_key" text,
	"size_bytes" bigint,
	"sha256" text,
	"contents" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "suspended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "suspension_reason" text;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "deletion_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "deletion_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "deletion_requested_by" text;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "deletion_export_id" uuid;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "deletion_export_overridden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "platform_tenants" ADD COLUMN "former_codes" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "platform_school_exports_tenant_idx" ON "platform_school_exports" USING btree ("tenant_id","created_at");