SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "grievance_officer_name" text;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "grievance_officer_designation" text;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "grievance_officer_email" text;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "grievance_officer_phone" text;--> statement-breakpoint
ALTER TABLE "privacy_settings" ADD COLUMN "grievance_response_days" integer DEFAULT 30 NOT NULL;