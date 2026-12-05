-- AUD-032: transport and hostel fee structures (kind, fee head), the pro-rata rule for months used in part, and transport fee slabs that price route stops. Existing structures are CLASS (default) with no fee head, so the check holds.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- migration-lint: allow validating-constraint -- pre-launch: fee structures and route stops are a few dozen rows per school; existing rows are CLASS with a NULL fee head and NULL fee slab, so the keys and the check hold and validate at once
CREATE TYPE "public"."fee_structure_kind" AS ENUM('CLASS', 'TRANSPORT', 'HOSTEL');--> statement-breakpoint
CREATE TYPE "public"."prorata_rule" AS ENUM('FULL_MONTH', 'HALF_MONTH', 'DAILY', 'NO_CHARGE');--> statement-breakpoint
CREATE TABLE "transport_fee_slabs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"monthly_fee" numeric(12, 2) NOT NULL,
	"description" text,
	CONSTRAINT "transport_fee_slabs_fee_chk" CHECK ("transport_fee_slabs"."monthly_fee" >= 0)
);
--> statement-breakpoint
ALTER TABLE "fee_structures" ADD COLUMN "kind" "fee_structure_kind" DEFAULT 'CLASS' NOT NULL;--> statement-breakpoint
ALTER TABLE "fee_structures" ADD COLUMN "fee_head_id" uuid;--> statement-breakpoint
ALTER TABLE "finance_settings" ADD COLUMN "prorata_rule" "prorata_rule" DEFAULT 'FULL_MONTH' NOT NULL;--> statement-breakpoint
ALTER TABLE "transport_route_stops" ADD COLUMN "fee_slab_id" uuid;--> statement-breakpoint
ALTER TABLE "transport_fee_slabs" ADD CONSTRAINT "transport_fee_slabs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "transport_fee_slabs_tenant_name_uq" ON "transport_fee_slabs" USING btree ("tenant_id",lower("name")) WHERE "transport_fee_slabs"."is_active" = true;--> statement-breakpoint
ALTER TABLE "fee_structures" ADD CONSTRAINT "fee_structures_fee_head_id_fee_heads_id_fk" FOREIGN KEY ("fee_head_id") REFERENCES "public"."fee_heads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transport_route_stops" ADD CONSTRAINT "transport_route_stops_fee_slab_id_transport_fee_slabs_id_fk" FOREIGN KEY ("fee_slab_id") REFERENCES "public"."transport_fee_slabs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_structures" ADD CONSTRAINT "fee_structures_kind_head_chk" CHECK (("fee_structures"."kind" = 'CLASS') = ("fee_structures"."fee_head_id" IS NULL));
