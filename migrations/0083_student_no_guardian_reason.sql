-- AUD-136: why a student was admitted with no parent or guardian on record gets its own column. Until now the admission appended it to description as "No parent or guardian on record: <reason>" (always last); the backfill moves it out: the text after the marker becomes no_guardian_reason, the text before it stays the description (null when nothing is left). Adding a nullable column is metadata only; the UPDATE touches only the rows holding the marker (a scan of one school's students).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "students" ADD COLUMN IF NOT EXISTS "no_guardian_reason" text;--> statement-breakpoint
UPDATE "students"
SET "no_guardian_reason" = left(btrim(substr("description", strpos("description", 'No parent or guardian on record: ') + length('No parent or guardian on record: ')), E' \t\r\n'), 500),
    "description" = nullif(btrim(left("description", strpos("description", 'No parent or guardian on record: ') - 1), E' \t\r\n'), ''),
    "updated_at" = now()
WHERE "no_guardian_reason" IS NULL AND strpos("description", 'No parent or guardian on record: ') > 0;
