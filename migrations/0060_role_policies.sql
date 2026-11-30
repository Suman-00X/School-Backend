CREATE TABLE "role_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"role" "user_role" NOT NULL,
	"removed" text[] DEFAULT '{}'::text[] NOT NULL,
	"added" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "role_policies_size_chk" CHECK (cardinality("role_policies"."removed") + cardinality("role_policies"."added") <= 500)
);
--> statement-breakpoint
ALTER TABLE "role_policies" ADD CONSTRAINT "role_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_policies" ADD CONSTRAINT "role_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "role_policies_tenant_role_uq" ON "role_policies" USING btree ("tenant_id","role") WHERE "role_policies"."is_active" = true;