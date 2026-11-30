SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- migration-lint: allow index-not-concurrent -- students is one school's roll (thousands of rows), built in well under a second; the digests are NULL until scripts/encrypt-sensitive-fields.js runs
DROP INDEX "students_tenant_pen_uq";--> statement-breakpoint
DROP INDEX "students_tenant_apaar_id_uq";--> statement-breakpoint
ALTER TABLE "parents" ADD COLUMN "annual_income_encrypted" text;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "pen_digest" text;--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN "apaar_id_digest" text;--> statement-breakpoint
CREATE UNIQUE INDEX "students_tenant_pen_digest_uq" ON "students" USING btree ("tenant_id","pen_digest") WHERE "students"."pen_digest" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "students_tenant_apaar_id_digest_uq" ON "students" USING btree ("tenant_id","apaar_id_digest") WHERE "students"."apaar_id_digest" IS NOT NULL;