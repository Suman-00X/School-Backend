-- D-90: the school's time format (12- or 24-hour) and number grouping (Indian or international), set in School settings. Existing schools take their country's, as new ones do (format.util.js defaultTimeFormat, defaultNumberGrouping): India 12-hour with Indian grouping.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "time_format" text DEFAULT '12_HOUR' NOT NULL;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "number_grouping" text DEFAULT 'INDIAN' NOT NULL;--> statement-breakpoint
UPDATE "tenants" SET "number_grouping" = 'INTERNATIONAL' WHERE "country" <> 'IN';--> statement-breakpoint
UPDATE "tenants" SET "time_format" = '24_HOUR' WHERE "country" NOT IN ('IN', 'US', 'CA', 'AU', 'NZ', 'PH', 'PK', 'BD', 'NP', 'LK', 'EG', 'SA', 'AE', 'MY');
