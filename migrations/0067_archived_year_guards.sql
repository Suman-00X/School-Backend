/* AUD-055: archived years are read-only (0004) for their fee set-up, concession grants,
   class tests and transport too, not only for their academic records. Collecting money is
   not frozen: invoices, their lines, payments and refunds of an archived year stay writable,
   so arrears can still be paid, refunded, cancelled and charged late fees (AR-E1-2).
   Certificates are documents issued today: one about an archived year can still be issued
   (an alumnus' TC), but an issued certificate never changes, in any year, except to be
   cancelled. Only triggers are added: no table is rewritten or scanned. */
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
/* Rows that reach their year through a parent row: TG_ARGV[0] the parent table,
   TG_ARGV[1] this table's column holding the parent's id */
CREATE OR REPLACE FUNCTION guard_archived_year_child_rows() RETURNS trigger AS $$
DECLARE
  year_id uuid;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    EXECUTE format('SELECT academic_year_id FROM %I WHERE id = $1', TG_ARGV[0])
      INTO year_id USING (to_jsonb(OLD) ->> TG_ARGV[1])::uuid;
    PERFORM assert_academic_year_writable(year_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    EXECUTE format('SELECT academic_year_id FROM %I WHERE id = $1', TG_ARGV[0])
      INTO year_id USING (to_jsonb(NEW) ->> TG_ARGV[1])::uuid;
    PERFORM assert_academic_year_writable(year_id);
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DO $$
DECLARE
  guarded text;
BEGIN
  FOREACH guarded IN ARRAY ARRAY[
    'fee_structures', 'installment_plans', 'student_installment_plans', 'student_concessions',
    'assessments', 'transport_assignments'
  ] LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_archived_year_rows()',
      guarded || '_archive_guard', guarded
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER fee_structure_items_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON fee_structure_items
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_child_rows('fee_structures', 'fee_structure_id');
--> statement-breakpoint
CREATE TRIGGER fee_structure_plans_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON fee_structure_plans
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_child_rows('fee_structures', 'fee_structure_id');
--> statement-breakpoint
CREATE TRIGGER plan_installments_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON plan_installments
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_child_rows('installment_plans', 'installment_plan_id');
--> statement-breakpoint
CREATE TRIGGER assessment_marks_archive_guard BEFORE INSERT OR UPDATE OR DELETE ON assessment_marks
  FOR EACH ROW EXECUTE FUNCTION guard_archived_year_child_rows('assessments', 'assessment_id');
--> statement-breakpoint
/* An issued certificate is a record of what was certified: it is cancelled, never edited or
   deleted (a reprint must match the original) */
CREATE OR REPLACE FUNCTION guard_issued_certificates() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Certificate % cannot be deleted: cancel it instead', OLD.serial_number USING ERRCODE = 'ZA409';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'updated_at'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'updated_at'])
     OR (OLD.status = 'CANCELLED' AND NEW.status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'Certificate % cannot be changed once issued: cancel it and issue a new one', OLD.serial_number USING ERRCODE = 'ZA409';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER certificates_issued_guard BEFORE UPDATE OR DELETE ON certificates
  FOR EACH ROW EXECUTE FUNCTION guard_issued_certificates();
