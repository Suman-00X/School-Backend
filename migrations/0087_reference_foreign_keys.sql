-- AUD-135: the three references without a foreign key get one. (1) transport_assignments.previous_assignment_id: links to a missing assignment are cleared first (the link only says which assignment this one replaced; rows in archived years too, so the archive guard is off for that UPDATE, as 0053 did) and reported in a WARNING. (2) gateway_settlements.journal_entry_id: never cleared (the settlement would lose its ledger entry); if any points at a missing entry the key stays NOT VALID (new rows are still checked), a WARNING gives the count, and VALIDATE can be run once they are fixed. (3) calendar_events.class_ids (uuid[]: an array can't have a foreign key): triggers check that every id is a class when an event is added or its classes change, and refuse to delete a class an event uses (SQLSTATE 23503, so the API answers as for any foreign key: 422 on write, 409 on a class delete); existing events naming a missing class are left as they are and reported. Locks: SHARE ROW EXCLUSIVE on the five tables (transport_assignments, gateway_settlements, journal_entries, calendar_events, classes) (writes wait, reads go on) until COMMIT; the backfill and the scans for VALIDATE read a few thousand rows per school.
-- migration-lint: allow index-not-concurrent, disable-trigger -- the two indexes are on small tables (a school's transport assignments and gateway settlements); the archive guard is off only around the one UPDATE that clears dangling links in archived years too, and on again in the same transaction (as 0053 did)
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "transport_assignments" DISABLE TRIGGER "transport_assignments_archive_guard";--> statement-breakpoint
DO $$
DECLARE
  cleared int;
BEGIN
  UPDATE transport_assignments a SET previous_assignment_id = NULL, updated_at = now()
  WHERE a.previous_assignment_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM transport_assignments p WHERE p.id = a.previous_assignment_id);
  GET DIAGNOSTICS cleared = ROW_COUNT;
  IF cleared > 0 THEN
    RAISE WARNING 'AUD-135: cleared previous_assignment_id on % transport assignment(s) whose earlier assignment does not exist', cleared;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "transport_assignments" ENABLE TRIGGER "transport_assignments_archive_guard";--> statement-breakpoint
ALTER TABLE "transport_assignments" ADD CONSTRAINT "transport_assignments_previous_assignment_id_transport_assignments_id_fk" FOREIGN KEY ("previous_assignment_id") REFERENCES "public"."transport_assignments"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "transport_assignments" VALIDATE CONSTRAINT "transport_assignments_previous_assignment_id_transport_assignments_id_fk";--> statement-breakpoint
ALTER TABLE "gateway_settlements" ADD CONSTRAINT "gateway_settlements_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
DO $$
DECLARE
  dangling int;
BEGIN
  SELECT count(*) INTO dangling FROM gateway_settlements s
  WHERE s.journal_entry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = s.journal_entry_id);
  IF dangling = 0 THEN
    ALTER TABLE gateway_settlements VALIDATE CONSTRAINT gateway_settlements_journal_entry_id_journal_entries_id_fk;
  ELSE
    RAISE WARNING 'AUD-135: % gateway settlement(s) point at a missing journal entry; gateway_settlements_journal_entry_id_journal_entries_id_fk is left NOT VALID until they are fixed', dangling;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_settlements_journal_entry_idx" ON "gateway_settlements" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transport_assignments_previous_assignment_idx" ON "transport_assignments" USING btree ("previous_assignment_id");--> statement-breakpoint
/* calendar_events.class_ids: every id a class (KEY SHARE on them, as a foreign key takes, so a
   class can't be deleted while the event is being written) */
CREATE OR REPLACE FUNCTION calendar_event_classes_exist() RETURNS trigger AS $$
DECLARE
  missing uuid;
BEGIN
  IF NEW.class_ids IS NULL OR cardinality(NEW.class_ids) = 0 THEN
    RETURN NEW;
  END IF;
  PERFORM 1 FROM classes c WHERE c.id = ANY (NEW.class_ids) FOR KEY SHARE;
  SELECT u.class_id INTO missing FROM unnest(NEW.class_ids) AS u(class_id)
  WHERE NOT EXISTS (SELECT 1 FROM classes c WHERE c.id = u.class_id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'insert or update on table "calendar_events" violates the class reference of "class_ids"'
      USING ERRCODE = '23503', CONSTRAINT = 'calendar_events_class_ids_fk',
            DETAIL = format('Key (class_ids)=(%s) is not present in table "classes".', missing);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER calendar_events_class_ids_insert_fk BEFORE INSERT ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION calendar_event_classes_exist();--> statement-breakpoint
CREATE TRIGGER calendar_events_class_ids_update_fk BEFORE UPDATE OF class_ids ON calendar_events
  FOR EACH ROW WHEN (NEW.class_ids IS DISTINCT FROM OLD.class_ids) EXECUTE FUNCTION calendar_event_classes_exist();--> statement-breakpoint
CREATE OR REPLACE FUNCTION classes_unused_by_calendar_events() RETURNS trigger AS $$
DECLARE
  used int;
BEGIN
  SELECT count(*) INTO used FROM calendar_events e WHERE e.class_ids @> ARRAY[OLD.id];
  IF used > 0 THEN
    RAISE EXCEPTION 'update or delete on table "classes" violates the class reference of "calendar_events"'
      USING ERRCODE = '23503', CONSTRAINT = 'calendar_events_class_ids_fk',
            DETAIL = format('Key (id)=(%s) is still referenced from table "calendar_events" (%s event(s)).', OLD.id, used);
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER classes_calendar_events_fk BEFORE DELETE ON classes
  FOR EACH ROW EXECUTE FUNCTION classes_unused_by_calendar_events();--> statement-breakpoint
DO $$
DECLARE
  dangling int;
BEGIN
  SELECT count(*) INTO dangling FROM calendar_events e
  WHERE e.class_ids IS NOT NULL
    AND EXISTS (SELECT 1 FROM unnest(e.class_ids) AS u(class_id) WHERE NOT EXISTS (SELECT 1 FROM classes c WHERE c.id = u.class_id));
  IF dangling > 0 THEN
    RAISE WARNING 'AUD-135: % calendar event(s) name a class that does not exist (left as they are; they must be fixed before their classes can be changed)', dangling;
  END IF;
END $$;
