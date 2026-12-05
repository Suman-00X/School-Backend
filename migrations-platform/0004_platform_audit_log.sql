CREATE TYPE "public"."platform_audit_actor_type" AS ENUM('SYSTEM_ADMIN', 'CLI', 'SYSTEM', 'ANONYMOUS');--> statement-breakpoint
CREATE TYPE "public"."platform_audit_outcome" AS ENUM('SUCCESS', 'FAILURE');--> statement-breakpoint
CREATE TABLE "platform_audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"outcome" "platform_audit_outcome" DEFAULT 'SUCCESS' NOT NULL,
	"actor_type" "platform_audit_actor_type" NOT NULL,
	"system_admin_id" uuid,
	"actor_label" text,
	"tenant_id" uuid,
	"school_code" text,
	"ip_address" text,
	"user_agent" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "platform_audit_log_occurred_idx" ON "platform_audit_log" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "platform_audit_log_tenant_idx" ON "platform_audit_log" USING btree ("tenant_id","occurred_at");--> statement-breakpoint
CREATE INDEX "platform_audit_log_admin_idx" ON "platform_audit_log" USING btree ("system_admin_id","occurred_at");--> statement-breakpoint
CREATE INDEX "platform_audit_log_action_idx" ON "platform_audit_log" USING btree ("action","occurred_at");--> statement-breakpoint
-- Append-only (AUD-037): no role, the application's included, may change or remove an entry
CREATE FUNCTION "platform_audit_log_append_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'platform_audit_log is append-only: % is not allowed', TG_OP;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "platform_audit_log_no_change" BEFORE UPDATE OR DELETE ON "platform_audit_log"
  FOR EACH ROW EXECUTE FUNCTION "platform_audit_log_append_only"();--> statement-breakpoint
CREATE TRIGGER "platform_audit_log_no_truncate" BEFORE TRUNCATE ON "platform_audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "platform_audit_log_append_only"();
