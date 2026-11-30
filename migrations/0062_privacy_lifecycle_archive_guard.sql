/* Archived academic years stay read-only, except for the data-lifecycle code (erasure of a
   person, retention purges of leavers' optional data), which sets app.privacy_lifecycle for
   its own transaction only (SET LOCAL, src/modules/privacy/shared/utils/lifecycle.util.js).
   Without it, a person whose records sit in an archived year could never be erased. */
CREATE OR REPLACE FUNCTION assert_academic_year_writable(year_id uuid) RETURNS void AS $$
DECLARE
  archived_name text;
BEGIN
  IF year_id IS NULL OR current_setting('app.privacy_lifecycle', true) = 'on' THEN
    RETURN;
  END IF;
  SELECT y.year_name INTO archived_name FROM academic_years y WHERE y.id = year_id AND y.archived_at IS NOT NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'Academic year % is archived and read-only', archived_name USING ERRCODE = 'ZA409';
  END IF;
END;
$$ LANGUAGE plpgsql;
