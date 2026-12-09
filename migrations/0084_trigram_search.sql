-- AUD-086: substring searches (ILIKE '%…%') get trigram indexes: users (name, email, phone), students (admission number, student code), certificates (number), library books (title, authors, ISBN), inventory items, categories and vendors. Names and authors are searched through IMMUTABLE SQL wrappers of concat_ws / array_to_string (only STABLE, so no index can hold them); the API's queries use the same functions (common/database/search.js). pg_trgm is a trusted extension (PostgreSQL 13+): the database owner may create it, as on Neon. Where it can't be created the functions are still made, the indexes are skipped with a WARNING, and the searches work as before (a scan); create the extension as a superuser, then run the index block again (docs/OPERATIONS.md). Each CREATE INDEX holds a SHARE lock on its table (writes wait, reads go on) until COMMIT; these tables hold a school's thousands of rows, so the builds take well under a second.
-- migration-lint: allow index-not-concurrent -- (built by EXECUTE in the DO block, out of the linter's sight) per-school tables of thousands of rows: each GIN build takes well under a second
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN insufficient_privilege OR feature_not_supported OR undefined_file OR invalid_parameter_value THEN
  RAISE WARNING 'pg_trgm could not be created (%): the trigram search indexes are skipped', SQLERRM;
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION school_search_name(first_name text, middle_name text, last_name text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT concat_ws(' ', first_name, middle_name, last_name) $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION school_search_name(first_name text, last_name text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT concat_ws(' ', first_name, last_name) $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION school_search_list(items text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string(items, ' ') $$;--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_opclass WHERE opcname = 'gin_trgm_ops') THEN
    RAISE WARNING 'pg_trgm is not installed: the trigram search indexes are skipped';
    RETURN;
  END IF;
  EXECUTE 'CREATE INDEX IF NOT EXISTS "certificates_serial_number_trgm_idx" ON "certificates" USING gin ("serial_number" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_categories_name_trgm_idx" ON "inventory_categories" USING gin ("name" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_items_sku_trgm_idx" ON "inventory_items" USING gin ("sku" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_items_name_trgm_idx" ON "inventory_items" USING gin ("name" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_vendors_name_trgm_idx" ON "inventory_vendors" USING gin ("name" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_vendors_contact_person_trgm_idx" ON "inventory_vendors" USING gin ("contact_person" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_vendors_phone_trgm_idx" ON "inventory_vendors" USING gin ("phone" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_vendors_email_trgm_idx" ON "inventory_vendors" USING gin ("email" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "inventory_vendors_tax_id_trgm_idx" ON "inventory_vendors" USING gin ("tax_id" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "library_books_title_trgm_idx" ON "library_books" USING gin ("title" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "library_books_authors_trgm_idx" ON "library_books" USING gin (school_search_list("authors") gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "library_books_isbn_trgm_idx" ON "library_books" USING gin ("isbn" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "users_full_name_trgm_idx" ON "users" USING gin (school_search_name("first_name", "middle_name", "last_name") gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "users_short_name_trgm_idx" ON "users" USING gin (school_search_name("first_name", "last_name") gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "users_email_trgm_idx" ON "users" USING gin ("email" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "users_phone_trgm_idx" ON "users" USING gin ("phone" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "students_admission_number_trgm_idx" ON "students" USING gin ("admission_number" gin_trgm_ops)';
  EXECUTE 'CREATE INDEX IF NOT EXISTS "students_student_code_trgm_idx" ON "students" USING gin ("student_code" gin_trgm_ops)';
END $$;
