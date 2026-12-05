CREATE TABLE "platform_message_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"template_key" text,
	"ref_type" text NOT NULL,
	"ref_id" text,
	"status" text NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_message_usage" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"month" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_message_usage_tenant_id_channel_month_pk" PRIMARY KEY("tenant_id","channel","month")
);
--> statement-breakpoint
CREATE TABLE "platform_messaging_limits" (
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"monthly_cap" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_messaging_limits_tenant_id_channel_pk" PRIMARY KEY("tenant_id","channel")
);
--> statement-breakpoint
ALTER TABLE "platform_message_receipts" ADD CONSTRAINT "platform_message_receipts_tenant_id_platform_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."platform_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_message_usage" ADD CONSTRAINT "platform_message_usage_tenant_id_platform_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."platform_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_messaging_limits" ADD CONSTRAINT "platform_messaging_limits_tenant_id_platform_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."platform_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "platform_message_receipts_provider_uq" ON "platform_message_receipts" USING btree ("provider","provider_message_id");--> statement-breakpoint
CREATE INDEX "platform_message_receipts_created_idx" ON "platform_message_receipts" USING btree ("created_at");