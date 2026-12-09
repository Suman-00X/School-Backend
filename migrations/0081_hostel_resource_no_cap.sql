-- U34: a mess, laundry or custom resource may have no cap; a null capacity is no cap. Metadata only (no rewrite, no scan). hostel_resources_capacity_chk (capacity BETWEEN 1 AND 10000) already passes a null, so it stays.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "hostel_resources" ALTER COLUMN "capacity" DROP NOT NULL;
