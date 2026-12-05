CREATE TABLE "platform_phone_directory" (
	"phone_digest" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_phone_directory_phone_digest_tenant_id_user_id_pk" PRIMARY KEY("phone_digest","tenant_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "platform_phone_directory" ADD CONSTRAINT "platform_phone_directory_tenant_id_platform_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."platform_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_phone_directory_user_idx" ON "platform_phone_directory" USING btree ("tenant_id","user_id");