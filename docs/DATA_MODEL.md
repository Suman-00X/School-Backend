# Data Model

The backend uses two kinds of database, each for the kind of data it handles best. **Every school has its own PostgreSQL database and its own MongoDB database** (`school_<code>`). A small platform database lists the schools (see [OPERATIONS.md › A database per school](OPERATIONS.md#a-database-per-school)).

| | PostgreSQL | MongoDB |
|---|---|---|
| **Holds** | The school's records: people, sign-in sessions, academics, attendance, timetable, exams, marks, homework, diary, behaviour log, certificates, fees, payments, library, transport, hostel, HR and payroll, inventory, helpdesk, privacy | Logs and documents: audit trail, notifications, announcements, import jobs, file metadata, once-only claims |
| **Why** | Foreign keys, unique and check constraints, multi-row transactions, row locks, joins for reports | Append-heavy writes, flexible payloads, read back whole, no joins needed |
| **Access** | Drizzle ORM through `createRepository` (`src/common/database`) | Mongoose, through `createMongoRepository` where a module needs CRUD |
| **Schema changes** | SQL migrations (`npm run db:generate`, then `npm run db:migrate`) | Schemas in code; `npm run mongo:sync-indexes` for indexes |

**Rule of thumb for new data:**
- **PostgreSQL** if other records reference it, it must be unique or consistent with other rows, it involves money, or it is reported on with joins.
- **MongoDB** if it is written once and read back as a whole document (logs, messages, file metadata).

---

## Where definitions live

- Each submodule owns its tables in `src/modules/<module>/<submodule>/models/*.schema.js`. MongoDB models are in `models/*.model.js`.
- Enums used in several submodules of a module live in `src/modules/<module>/shared/constants`.
- Framework tables in every school's database (`tenants`, `serial_counters`, `idempotency_keys`, `job_outbox`) are in `src/common/database/platform.schema.js`. The platform database's tables are in `src/common/tenancy/registry.schema.js` (registry, login directories, messaging usage) and in the platform module's `models/*.registry.js` (the admin console).
- `src/database.schema.js` registers every table with the ORM.
- Generated SQL lives in [`migrations/`](../migrations/). It also holds hand-written triggers, such as the archived-year guard.

## Conventions (PostgreSQL)

- **Base columns** (`baseColumns()` in `common/database/columns.js`) are on every module table:
  - `id uuid DEFAULT gen_random_uuid()`
  - `tenant_id → tenants.id`
  - `is_active`, `created_at`, `updated_at`
- **Tenancy:** each school's rows are in that school's own database; a request can only reach the database of the school in its token. The `tenant_id` column and the repository's `tenant_id` filter stay as a second safety net (raw SQL filters it too).
- **Soft delete:** `is_active = false`, and reads only return active rows. Where a soft-deleted row could block re-creating it, the unique index is **partial** (`WHERE is_active = true`).
- **Types:**
  - **Dates without time** (dob, due dates, attendance dates) use `date`, returned as `"YYYY-MM-DD"`. "Today" is the school's time zone (`tenants.timezone`).
  - **Marks** use `numeric(6,2)`, returned as numbers.
  - **Money** is `numeric(12,2)`, returned as numbers in rupees. Arithmetic is done in integer paise (`common/money`).
- **Invariants in the database:** CHECK constraints (dates in order, amounts positive, pass ≤ max), generated columns (`invoices.balance`) and triggers (archived years are read-only).
- **Foreign keys are indexed** (AUD-134, migration 0086): every reference to a school record has an index led by it (or by tenant_id and it); references to users only where a list filters by them (actor columns such as `created_by` are not indexed). New references follow the same rule.
- **Search indexes:** list searches by part of a value (`ILIKE '%…%'`) have GIN trigram indexes (`pg_trgm`, `gin_trgm_ops`; migration 0084, AUD-086): users' names, email and phone, students' admission number and code, certificate numbers, library titles, authors and ISBNs, inventory items, categories and vendors. Names and author lists are indexed and searched as `school_search_name(first, [middle,] last)` and `school_search_list(authors)`, IMMUTABLE SQL functions of the migration (`common/database/search.js`).
- **Concurrency:** rows whose invariants span requests are locked with `SELECT … FOR UPDATE`. Examples: invoices when paying, academic years when archiving.
- **Generated codes** (`STU26-000001`, `ADM26-0001`, `INV26-000001`, `RCPT26-000001`) come from `serial_counters`. They are gapless, because the counter increment rolls back with the transaction. Roll numbers (`1A-001`) count per section (`ROLL-<yy>-<class><section>`); renumbering a section restarts its counter after the last number it re-issued.
- **Naming:** `snake_case` in SQL, `camelCase` in the API (`class_order` ↔ `classOrder`).
- **Names and codes of master records** (so the same thing cannot be entered twice under two spellings):
  - **Names** (`name()` in `common/validation/schemas.js`) are trimmed, with inner runs of spaces collapsed to one, and are **unique ignoring case**: the unique index is on `lower(column)`. This covers class, subject, grade scale (and band grade), result policy, assessment scheme, exam, fee head, installment plan (and installment), fee structure, late-fee rule, concession, leave type, hostel, hostel room number, hostel resource, transport route and stop, inventory category and operator role names. Vendor, item, ledger account, salary component, period and book category names are tidied the same way but are not unique.
  - **Codes** (`code()`) are trimmed and upper-cased, then checked against the code's format: subject codes `^[A-Z][A-Z0-9-]{1,9}$` (MA01, PHY-PR); fee head, leave type, salary component and hostel codes 2–20 letters, digits, `-` or `_`, starting with a letter or digit. Stored upper-case, so their plain unique indexes are case-insensitive in effect. Vehicle registrations drop spaces and hyphens (`KA01AB1234`).
  - **Academic year names** are derived from the dates, never typed (below). **Classes** are one of 15 fixed levels (below). **Section names** are 1–5 letters or digits, upper-cased.
  - A unique index hit returns a readable 409 ("A fee head named Tuition already exists"): each repository registers its indexes' messages with `describeDuplicates` (`common/database/duplicates.js`), and the error handler quotes the value as the client sent it.

---

## PostgreSQL tables

### Platform database: `common/tenancy/registry.schema.js` and `modules/platform/*/models/*.registry.js`

In the platform database (`DATABASE_URL`) only, with its own migrations in `migrations-platform/`.

| Table | Purpose | Key constraints |
|---|---|---|
| `platform_tenants` | One row per school: code, name, ACTIVE/SUSPENDED, its PostgreSQL and MongoDB database names, and optional encrypted connection strings for a school on its own servers | `code` and `database_name` unique; `id` equals the school's `tenants.id` |
| `platform_tenant_tombstones` | What is left of a deleted school: code, name, when it was created and deleted, who asked, the export taken first (or that it was overridden). Nothing of its data | |
| `platform_account_directory` | The login directory: one row per account, keyed by an HMAC digest of the email (never the address), so sign-in finds a person's schools from the email alone. Rebuilt from the schools with `npm run directory:rebuild` | PK (`email_digest`, `tenant_id`) |
| `platform_phone_directory` | The same for mobile-code sign-in: a keyed digest of the E.164 number, family accounts (PARENT, STUDENT) only; several accounts may share a number | PK (`phone_digest`, `tenant_id`, `user_id`) |
| `platform_message_usage` | Messages each school sent per channel and month (`YYYY-MM`, school time), counted when a provider accepts one | PK (tenant, channel, month) |
| `platform_messaging_limits` | A school's monthly cap per channel, set by the owner (`npm run messaging:limit`); no row = no limit | PK (tenant, channel) |
| `platform_message_receipts` | A provider's message id → the school and the notification or sign-in code it reports on, so delivery webhooks reach the right school. No number or text. Removed after `MESSAGE_RECEIPT_RETENTION_DAYS` | Unique (provider, provider message id) |
| `platform_admins` | System admins of the admin console: lower-cased email, scrypt password hash, status, `sessions_valid_after`, the authenticator secret (encrypted) and digests of unused recovery codes | Unique email |
| `platform_audit_log` | Every admin-console action and sign-in: actor (admin, CLI user or job), school, outcome, IP, details (never secrets or school users' personal data) | Indexed by time, school, admin and action |
| `platform_school_exports` | A school's data export: status, storage key, size, SHA-256, what it holds, expiry (`PLATFORM_EXPORT_RETENTION_DAYS`) | Indexed by (tenant, created) |

### School basics: `common/database/platform.schema.js`

In every school's database.

| Table | Purpose | Key constraints |
|---|---|---|
| `tenants` | One row per school: name, contact, time zone, currency, country, `logo_key` | `code` unique |
| `serial_counters` | Per-school number sequences behind generated codes | PK (`tenant_id`, `scope`), incremented with `INSERT … ON CONFLICT` |
| `idempotency_keys` | A write's `Idempotency-Key` per user and operation, with a fingerprint of the request, the resource it produced (same transaction as the write) and the response sent: a repeat gets that response instead of a second write. Purged daily after expiry | Unique (tenant, user, scope, key) |
| `job_outbox` | Background jobs queued by a request, written in the request's transaction and handed to the queue after the commit; rows the queue did not take are handed over by the relay. Sent rows are purged after `OUTBOX_RETENTION_DAYS` (7) | Indexed by due time and sent time |

### Auth module

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| sessions | `auth_sessions` | One signed-in device: digest of the refresh token's secret (rotated on every refresh; the previous digest is kept to detect a replayed token), expiry, last use, revocation and reason (e.g. IDLE), user agent, IP | Indexed by (tenant, user) |
| credentials | `auth_tokens` | Single-use links: invitations and password resets. Only the digest is stored; spent once (`used_at`) or expired | Unique token digest |

### Users module

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| accounts | `users` | Login identity and personal details for every person, any role | Unique (`tenant_id`, `email`); email stored lower-case. `password_hash` is never returned |
| staff | `staff_members` | ADMIN, PRINCIPAL, ACCOUNTANT and STAFF profile: employee code, designation, department | `user_id` unique. Code `STF<yy>-000001` |
| teachers | `teachers` | Teacher profile | `user_id` unique. Code `TCHR<yy>-000001` |
| parents | `parents` | Parent/guardian profile | `user_id` unique. Code `PRT<yy>-000001` |
| students | `students` | Student profile. `admission_number` is generated on admission (`ADM<yy>-<serial>`, yy = the admitting academic year's start year, serial per school per year, 4 digits and more) and never changes; numbers given before it was generated are kept. `no_guardian_reason`: why a student was admitted with no parent or guardian on record (AUD-136) | `user_id` unique. Unique (tenant, admission number) and (tenant, student code) |
| students | `student_parents` | Which parents belong to which student (relation, primary contact) | Partial unique (`student_id`, `parent_id`). One parent can have several children |

### Academics module

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| academic-years | `academic_years` | School years: weekly off days, off Saturdays (`off_saturdays`, e.g. `{2}` = second Saturday of every month), current flag, `current_until` (when it stopped being current: its teachers keep it one more month), `archived_at`. **`year_name` is derived from the dates**: `2026-27` when the year runs into the next calendar year, `2026` when it starts and ends in one. A year lasts at most 13 months (ends by start + 13 months − 1 day) and spans at most two calendar years | Unique name. **No two years of a school share a day** (API, under a per-school advisory lock; archived years count). **At most one current year** (partial unique). CHECK end > start. CHECK not both current and archived. **Archived years are read-only** (trigger) |
| classes | `classes` | Grade levels, shared across years. `level` is one of NURSERY, LKG, UKG, GRADE_1 … GRADE_12 (enum `class_level`); `class_name` and `class_order` come from it (Nursery 1, LKG 2, UKG 3, Class n = n + 3). Generated codes use the level's label: `1` for Class 1, `NUR`, `LKG`, `UKG` (STU26-1-000001, MA01-1A, LKGA-001). A class created before levels whose name matched none has a null level and keeps its own name and order (and its order in codes) | Partial unique (tenant, level). Unique `lower(class_name)` |
| subjects | `subjects` | Subjects offered | Unique code (upper-case) and `lower(subject_name)` |
| class-subjects | `class_subjects` | Subjects a class is taught in a year, required or optional, with weekly periods and its code (`MA221`). A required subject reaches every section, including later ones | Partial unique (year, class, subject) and (year, code) |
| subject-codes | `class_code_slots` | A class's place in the school's subject codes: its stage and position (the middle digits of `MA221`); the same every year, movable only while none of its codes is used | Unique (tenant, class) and (tenant, stage, position) |
| sections | `sections` | A class's division in one year (1-A, 2026-27), with class teacher, optional deputy class teacher (`deputy_class_teacher_id`: daily and half-day registers and the section's scope, not report cards) and capacity | Unique (year, class, section name). CHECK capacity > 0. CHECK the deputy is not the class teacher |
| section-subjects | `section_subjects` | Subjects taught in a section | Partial unique (section, subject) and (section, display code) |
| teacher-assignments | `teacher_assignments` | Who teaches a subject in a section. With the class and deputy class teachers of `sections`, drives teacher record-level scope (current academic year only) | Partial unique (section, subject) |
| enrollments | `student_enrollments` | A student's section and roll number for one year. Promotion adds next year's row. A new enrollment takes the section's next roll number; an assignment renumbers a section by the school's rule. Other records (attendance, marks, homework, report cards, transport, exports) refer to the student and section, never to the roll number, so renumbering breaks nothing; published report snapshots keep the roll number they were published with | Unique (year, student) and (section, roll number), across LEFT and removed rows too. Renumbering takes the section's counter row and the rows `FOR UPDATE` and goes through temporary values, so numbers can swap |
| enrollments | `enrollment_policies` | One per school (created with defaults on first read): `roll_number_order`, how roll numbers are ordered when assigned: `ALPHABETICAL` (default) or `RESULT_RANK` (the previous year's published final result) | Unique (tenant) |
| enrollments | `promotion_batches` | One promotion (a section, or one student) with every student's action (PROMOTE, REPEAT, LEAVE) and enrollments, so it can be undone as a whole; `deferred` when promoted before the year ended | Indexed by target year and source section |
| calendar | `calendar_events` | Holidays, events and exam days that affect working days; `class_ids` (uuid[]) names the classes taking part | CHECK end ≥ start. **Every class id is a class**: triggers stand in for the foreign key an array can't have (0087): checked when an event is added or its classes change, and a class an event names can't be deleted (23503) |
| attendance | `attendance_sessions` | One register: section × date × kind (DAY, FORENOON, AFTERNOON, PERIOD) × period (0 unless PERIOD). Periods keep the subject taught (the timetable's, or the one the teacher gave). `taken_by` is who took it last; `is_substitute` marks a period taken by a teacher other than the slot's timetabled teacher | Unique (section, date, kind, period); CHECK period > 0 exactly when kind is PERIOD; CHECK only periods are substitute registers. **A trigger refuses a period register for a free period** (ZA409) |
| attendance | `attendance_mode_rules` | How the school takes attendance (DAILY, TWO_SESSIONS, PERIOD_WISE) from a date on: one mode for every class, the latest rule starting on or before a day (none: DAILY) | Partial unique (school, date) on active rules. **A trigger refuses a rule starting before tomorrow** in the school's time zone (ZA422) |
| attendance | `attendance_free_periods` | A free (leisure) period: section × date × period with nobody of the section to take it, with `reason`, `marked_by`/`marked_at` and any lock override. No register is due: never a missing register, in nobody's attendance. Removing one sets `is_active` false; marking it again revives the row | Unique (section, date, period); CHECK period 1–20. **Triggers:** a period is free or has a register, never both (ZA409, serialised by an advisory lock on the period); archived years read-only |
| attendance | `attendance_records` | One student's mark in a register: PRESENT, ABSENT, LATE, HALF_DAY, EXCUSED | Unique (session, student). Indexed by student/date and section/date |
| attendance | `attendance_policies` | One per school: edit window for registers (then only `override_roles`, with a reason), period-presence threshold, low-attendance threshold and minimum days | Unique (tenant) |
| student-leaves | `student_leave_requests` | A parent's request for a child's leave: from/to date, `session` (FULL_DAY, FORENOON, AFTERNOON), `days` (school days, fixed when applying), reason category and text, status (PENDING, APPROVED, REJECTED, CANCELLED) with the decision and cancellation trail. `section_id` is the student's section when applying and decides who approves | CHECK dates in order, days > 0, a half day is one date and 0.5. Indexed by student/from date and section/status/from date. Archived years read-only (trigger) |
| timetable | `periods` | The bell schedule for a year | Partial unique (year, period number). CHECK end > start |
| timetable | `timetable_slots` | Section × weekday × period → subject, teacher, room | Partial uniques stop clashes: one slot per section, one per teacher, one per room, per weekday and period |
| scheduling | `scheduling_runs` | One generated timetable (classes of some sections, or an exam): request, the solver's result and report, a fingerprint of its inputs. A draft until applied; applying refuses when the inputs changed | Indexed by (year, kind, created) and exam |
| substitutions | `substitutions` | How one lesson of an absent teacher is covered on a date: SUBSTITUTE (a teacher, optionally another subject), ACTIVITY, LEISURE or NOT_NEEDED; section, period and absent teacher copied when planned | Partial unique (slot, date); a substitute covers one class per date and period (partial unique) |
| grading | `grade_scales`, `grade_bands` | Percentage bands → grade, grade point and descriptor. Templates: CBSE 9-point, CBSE co-scholastic, IB 1–7, US 4.0, UGC 10-point | One default scale per school. Unique grade per scale. CHECK band ranges; bands tile 0–100 without gaps or overlaps (API) |
| exams | `exams` | An exam in a year, with grade scale and `results_published_at` | Unique (year, exam name). CHECK dates in order |
| exams | `exam_papers` | A subject a section sits in an exam: date, start/end time, room, max/pass marks. Optional `component` (THEORY, PRACTICAL…: one paper per component) and `grading_type` (MARKS, or GRADE for subjects graded without marks) | Partial unique (exam, section, subject) for whole papers and (…, component) for components. CHECK MARKS: max > 0, 0 ≤ pass ≤ max; GRADE: no max or pass |
| marks | `marks` | A student's result in one paper: marks or a grade alone, `grade_is_manual`, absence with `absence_reason` (ABSENT, MEDICAL, EXEMPT) | Unique (student, paper). CHECK marks ≥ 0 (≤ max is checked by the API), reason only when absent |
| result-policies | `result_policies` | How marks become results: grading mode (MARKS, GRADES, GPA, PASS_FAIL), scales, GPA scale, pass criteria, compartment, grace, best-of-N, absence treatment, ranking, rounding | Partial unique name; one default per school. CHECKs: GPA needs a GPA scale ≤ 10, percents 0–100, grace per subject ≤ total, decimals 0–4, pass/fail never ranks |
| result-policies | `result_policy_subjects` | Per subject: SCHOLASTIC / CO_SCHOLASTIC, credits, mandatory (best-of), own minimum % | Unique (policy, subject). CHECK credits > 0, co-scholastic never mandatory |
| result-policies | `result_policy_assignments` | Where a policy applies: an exam in one class, an exam, or a class | CHECK exam or class set. Partial unique per target |
| assessment-schemes | `assessment_schemes`, `assessment_scheme_exams` | A term or annual result combining exams by weight (Term 1 40% + Term 2 60%), optional own policy, `results_published_at` | Partial unique (year, name). Unique (scheme, exam). CHECK 0 < weight ≤ 100; weights sum to 100 (API). Archived-year guard |
| assessment-schemes | `assessment_scheme_buckets` | A share of a scheme filled by teachers' own tests, assignments, projects and homework (items averaged per subject) | Partial unique (scheme, lower(name)). CHECK 0 < weight ≤ 100; exam and bucket weights sum to 100 (API) |
| assessments | `assessments` | A teacher's own marked work for a section and subject, counted in a bucket (or not: `counts`); a homework item takes its marks from the graded submissions | Partial unique homework. Indexed by (bucket, section, subject) |
| assessments | `assessment_marks` | A student's entry for an item: status (incl. EXEMPT, MEDICAL, ABSENT), marks, remarks | Unique (item, student) |
| exam-eligibility | `exam_eligibility_policies` | One per school: who may sit an exam: minimum attendance and maximum overdue fees, each off by default | Unique (tenant) |
| exam-eligibility | `exam_eligibility_exemptions` | A student allowed to sit one exam although a rule is not met, with the reason | Partial unique (exam, student) |
| admit-cards | `admit_cards` | A student's admit card for one exam (ISSUED, WITHDRAWN with reason); `details` freezes what it prints until generated again | Partial unique (exam, student) |
| report-cards | `result_publications` | One version of an exam's or scheme's published results: who, when, superseded or withdrawn, report count, changed count | Unique (exam or scheme, version). **One current version per exam or scheme** (partial unique). Exam/scheme row locked while publishing. Archived-year guard |
| certificates | `certificate_format_versions` | A school's format of one document type (BONAFIDE, CHARACTER, TRANSFER certificate, or the REPORT_CARD): HTML body and CSS, one row per saved version, never changed afterwards; the highest version is used | Unique (tenant, type, version) |
| certificates | `certificates` | A certificate issued to a student: serial `BC/2026-27/0001`, the format version, every placeholder value at issue (a reprint matches the original), ISSUED or CANCELLED with reason | Unique (tenant, serial). **One transfer certificate in force per student** (partial unique) |
| nep-policy | `nep_policies` | One per school: what it opts into under NEP 2020 (Holistic Progress Card and its stages, UDISE+ and APAAR exports) and its UDISE+ code; all off by default | Unique (tenant) |
| holistic-progress | `holistic_progress_records` | A student's Holistic Progress Card for one exam (term): per-subject levels (awareness, sensitivity, creativity, self and peer assessment), interests, strengths, remarks, parent feedback | Partial unique (exam, student). Archived-year guard |
| homework | `homework_assignments` | Homework for a section and subject: due date, max marks, late policy. Attachments are stored files owned by the homework | CHECK due ≥ assigned, max marks > 0 |
| homework | `homework_submissions` | A student's submission: text, status SUBMITTED / GRADED / RETURNED, late flag, marks, feedback | Partial unique (homework, student). CHECK marks ≥ 0. Attachments are stored files owned by the submission |
| diary | `diary_entries` | A line in a section's diary for a day (classwork, homework, notes), or a note to one student's family | Indexed by (section, date) and (student, date). Archived-year guard |
| diary | `diary_signatures` | A parent's signature on a student's diary for a day, with an optional note back; signing again replaces it | Partial unique (student, date) |
| behaviour-remarks | `behaviour_remarks` | One entry in a student's behaviour log: kind, severity (concerns and incidents), category, merit points, action taken, staff-only flag; the section at the time decides which teachers see it; a parent acknowledges it | Indexed by student, section and category with the date. Archived-year guard |
| behaviour-remarks | `behaviour_categories` | The school's own list of what entries are about, with polarity and default points; a used category is deactivated, not removed | Partial unique lower(label); unique (tenant, key) |
| behaviour-remarks | `behaviour_follow_ups` | Something to do about an entry (parent call, counselling, detention): assignee, due date, status, outcome (staff only); optionally shared with the family | Indexed by entry, assignee and student |
| behaviour-remarks | `behaviour_notes` | Staff-only notes on an entry, never shown to the family | Indexed by (entry, created) |

### Finance module

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| fee-heads | `fee_heads` | Fee categories (Tuition, Transport…) | Partial unique code and name |
| installment-plans | `installment_plans` | A year's ways of paying: Annual, Quarterly, Monthly… | Partial unique (year, name) |
| installment-plans | `plan_installments` | A plan's due dates and shares (the last absorbs rounding) | Unique (plan, sequence) and (plan, name). CHECK 0 < share ≤ 100. Shares add up to 100 (API) |
| installment-plans | `student_installment_plans` | The plan a student pays by in a year (null = each structure's default). Also the row locked to serialise billing, plan changes and concession changes | Unique (tenant, student, year) |
| late-fee-rules | `late_fee_rules` | Predefined late fees: grace days, optional maximum, school default | Partial unique name. **At most one default** (partial unique). CHECK grace 0–365, max > 0 |
| late-fee-rules | `late_fee_slabs` | Delay ranges with a FIXED or PER_DAY charge | Unique (rule, from day). CHECK from ≥ 1, to ≥ from, amount > 0. Contiguous from day 1 (API) |
| fee-structures | `fee_structures` | What a class pays in a year (annual amounts), whether it charges late fees, and its rule (none = school default) | Partial unique (year, class, name). CHECK no rule when it charges no late fee |
| fee-structures | `fee_structure_items` | Annual amount per fee head | Unique (structure, head). CHECK amount > 0 |
| fee-structures | `fee_structure_plans` | The plans a structure offers | Unique (structure, plan). **One default per structure** (partial unique) |
| concessions | `concessions` | Discount templates: percent, or fixed per year; category | Partial unique name. CHECK value > 0 and percent ≤ 100 |
| concessions | `concession_fee_heads` | The fee heads a concession is limited to (none = all) | Unique (concession, head) |
| concessions | `student_concessions` | A concession granted to a student for a year | Partial unique (student, concession, year) |
| invoices | `invoices` | One bill per student, structure and plan installment: gross, concessions, late fee (and waiver), total, paid, **generated `balance`**, status | Unique number. Partial unique (student, structure, installment) unless cancelled. **CHECK total = gross − concessions + late fee, and paid ≤ total** |
| invoices | `invoice_lines` | Bill lines per fee head: gross, concession, net | CHECK net = gross − concession, concession ≤ gross |
| invoices | `invoice_line_concessions` | Which concession took how much off a line (name copied for receipts) | CHECK amount > 0 |
| invoices | `invoice_generation_runs` | One bulk generation of invoices: request, students in order, progress committed with each batch, counts per plan, status (QUEUED, RUNNING, COMPLETED, FAILED) | **One open run per fee structure** (partial unique on QUEUED/RUNNING) |
| payments | `payments` | Cash or online payments; one receipt each; gateway ids; the part kept as credit; balance after | Unique receipt number. **Unique (tenant, gateway order) and (tenant, gateway payment id)**, which makes webhooks idempotent. CHECK amount > 0, 0 ≤ excess ≤ amount |
| payments | `payment_refunds` | Money paid back from a payment, or from a student's credit (no payment, no invoice). The amount is split into `from_credit`, `from_invoice` and `unallocated`. Also: method (ORIGINAL = back through the gateway); status (REQUESTED = waiting for an administrator, PENDING, PROCESSED, FAILED = reversed, REJECTED); source (STAFF, or GATEWAY for dashboard refunds); who requested, approved or rejected it, and why; `auto_approved` (within the school's approval limit). Numbered `RFND26-000001` on execution | Unique refund number and (provider, gateway refund id). CHECK the parts add up to the amount. **CHECK an executed staff refund has an approver**. A number exactly when executed. A credit refund is by hand, with nothing off an invoice. A rejection has a reason |
| past-payments | `past_payments` | What a family paid before the school moved in, for reference on the fee account and statement only: never posted to the books, never changed | Unique (tenant, entry key): importing a file twice adds nothing |
| settings | `finance_settings` | The school's finance settings: `refund_approval_limit` | Partial unique (tenant); CHECK limit ≥ 0 |
| settlements | `gateway_settlements` | Payment gateway payouts into the bank: amount that arrived, fees, tax, UTR, date, its journal entry | Unique (tenant, provider, settlement id): imported once. `journal_entry_id` → journal_entries (0087) |
| credits | `student_credit_balances` | A student's unused credit (overpayments), across years | Unique (tenant, student). **CHECK balance ≥ 0**; spent with a conditional update |
| credits | `student_credit_entries` | Credit history: OVERPAYMENT, APPLIED (to an invoice), REFUNDED (by a refund), REFUND_REVERSED | CHECK amount > 0; overpayments name their payment, applications their invoice |
| ledger | `ledger_accounts` | The school's chart of accounts: system accounts created on first use with stable codes (1000 Cash, 1010 Bank, 1020 Gateway clearing, 1100 Receivables, 1190 Refund suspense, 2100 Student credit, 3000 Opening balances, 4101… fee income per fee head, 4800 Late fees, 4900 Concessions as contra-income, 5800 Payment gateway charges) and the school's own | Partial unique (tenant, code), (tenant, system key) and (tenant, fee head). CHECK code format; fee-head accounts are FEE_INCOME income accounts |
| ledger | `journal_entries` | One balanced posting: `JE-000001`, date, narration, source (type, id, event), total, the entry it reverses | **Unique (tenant, source type, source id, event)**: a source event posts once. Unique reversal. **Triggers: no UPDATE/DELETE/TRUNCATE; deferred check at commit that debits = credits = total, ≥ 2 lines, one school** |
| ledger | `journal_lines` | A debit or a credit to an account, with the student for receivables and credit | CHECK exactly one side, positive. Same immutability and balance triggers |
| payment-settings | `payment_gateway_accounts` | The school's own Razorpay key id, **key secret and webhook secret encrypted at rest** | Partial unique tenant. Secrets never returned |

### Operations modules

Hostel, library, transport, HR and inventory have no foreign keys into each other. They reference users, students and academic years.

**Library**

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| policy | `library_policies` | One per school: fine block threshold, overdue block, closed days in fines, lost-copy fee and minimum, lost-and-found window, hold pickup days, reminders | Unique `tenant_id`. Created with the default rules on first read (`ON CONFLICT DO NOTHING`). CHECKs on amounts and days |
| closures | `library_closures` | Days closed outside the school calendar, entered by hand (from, to, reason) | CHECK to ≥ from |
| circulation-rules | `library_circulation_rules` | Loan days, loan limit, renewals, fine per day, grace days, maximum fine per borrower role (students optionally by class) and item type | Unique scope (role, class, item type, empty ones included) among active rows. CHECK class only for students, no `REFERENCE` rule |
| books | `library_books` | Catalogue: title, `authors text[]`, ISBN (normalised, checksum-validated), item type, category, optional subject, staff-only notes | Partial unique ISBN when present. CHECK published year |
| copies | `library_copies` | Physical copies with accession number `ACC-000001`, barcode, status (incl. `ON_HOLD`, `MISSING`), item type override, price, source | Unique accession number (never reused). Partial unique barcode |
| loans | `library_loans` | Issue → return/lost (→ found); borrower role and item type at issue; the rule's terms copied at issue; late fine, lost, damage charges; paid, waived, credited | **One open loan per copy** (partial unique, plus row locks). Generated `fine_outstanding`. CHECKs: due ≥ issue, status ↔ return date, lost/found dates, paid − credited + waived ≤ charges |
| loans | `library_fine_payments` | Fine payments with receipt `LIBR-000001` (cash, UPI, card, library credit) | Unique receipt. CHECK amount > 0 |
| loans | `library_fine_waivers` | Partial or full waivers with reason and who waived | CHECK amount > 0 |
| loans | `library_credit_entries` | Library credit ledger per borrower (+ reversed charges, − fines paid from credit) | CHECK amount ≠ 0; balance checked under the borrower lock |
| holds | `library_holds` | Reservations: WAITING (queued by `requested_at`) → READY (copy kept until `pickup_by`) → FULFILLED / EXPIRED / CANCELLED | Partial unique open hold per borrower and title; one READY hold per copy. CHECK state ↔ copy and dates |
| stock-checks | `library_stock_checks`, `library_stock_check_scans` | Stock-takes and their scans (FOUND, UNEXPECTED, UNKNOWN) | One OPEN check per school (partial unique). A copy is scanned once per check (partial unique) |

Lock order in the library: borrower (advisory lock), then loan, then book, then its copies and holds. Every change to a title's copies or holds takes the book row lock first, so hold allocation is serial per title.

**Transport**

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| vehicles | `transport_vehicles` | Bus/van: normalised registration, capacity, driver and attendant, insurance, fitness and permit expiry dates, status | Partial unique registration. CHECK capacity > 0 |
| routes | `transport_routes` | Route with code, vehicle | Partial unique name and code. **A vehicle serves at most one active route** (partial unique) |
| routes | `transport_route_stops` | Ordered stops: pickup and drop times, monthly fee | Partial unique (route, sequence) and (route, name) |
| fee-slabs | `transport_fee_slabs` | A fee band ("Up to 5 km", "Zone B"): its stops charge its monthly fee, so one change re-prices them all | Partial unique lower(name). CHECK fee ≥ 0 |
| assignments | `transport_assignments` | A student's seat on a route and stop for a year, with direction; changes link to the row they replaced (`previous_assignment_id`, a foreign key since 0087) | **One active assignment per student per year** (partial unique). Capacity checked under a route row lock |

**Hostel**

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| hostels | `hostels` | Hostel with resident gender (BOYS/GIRLS/COED) and warden | Partial unique name and code |
| rooms | `hostel_rooms` | Rooms with capacity (beds), type, monthly fee, status | Partial unique (hostel, room number). CHECK 1 ≤ capacity ≤ 50 |
| allocations | `hostel_allocations` | A student's bed for a date range `[from_date, to_date]` (open-ended when `to_date` is null), not tied to an academic year: pre-bookings, changeovers, transfers and roll-overs link to the allocation they continue | **No two ACTIVE allocations of one bed, and none of one student, share a day**: GiST exclusion constraints on `daterange(from_date, to_date, '[]')` (btree_gist), plus a room row lock. CHECK to_date ≥ from_date |
| resources | `hostel_resources` | Lockers, cupboards, study tables (in a room or hostel-wide), mess and laundry plans (hostel-wide), custom types; capacity (null = no cap, plans and custom types only, U34) and monthly fee (stored, not invoiced) | Partial unique (hostel, name). CHECK 1 ≤ capacity ≤ 10000 or null, plans have no room |
| resource-assignments | `hostel_resource_assignments` | A student's hold on a resource for a date range, tied to a bed allocation (ends with it) or standalone | Capacity per day checked under a resource row lock. Exclusion constraints: one hold of a resource per student per day, one mess (and one laundry) plan per student per day |

**HR**

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| staff-attendance | `staff_attendance` | Daily mark per employee, check-in/out, link to the leave that wrote it | Unique (tenant, user, date), also the upsert target |
| leaves | `leave_types` | Leave types with yearly quota, paid/unpaid, approval needed | Partial unique code and name. CHECK quota 0–366 |
| leaves | `leave_requests` | Requests with days (fixed at request time), half day, decision and cancellation trail | CHECK dates in order, days > 0, half day = one date and 0.5 |
| payroll | `salary_components` | Earnings and deductions: fixed or percent of basic | Partial unique code. CHECK percent ≤ 100 |
| payroll | `employee_salaries`, `employee_salary_lines` | Salary revisions effective from the 1st of a month, with component values. **Bank account and PAN are encrypted at rest** (AES-256-GCM) | Partial unique (user, effective from) |
| payroll | `salary_arrears` | Arrears a revision owes for months whose payroll is finalized (from, to), the run that pays them and when it was finalized (B13) | Unique per revision |
| payroll | `payroll_runs` | One run per month: DRAFT → FINALIZED | Unique (tenant, month) |
| payroll | `payslips` | Snapshot per employee: earnings and deductions (jsonb), loss of pay, net pay, masked bank details. Numbered `PSL-202609-0001` at finalization | Unique (run, user) and payslip number. CHECK amounts ≥ 0 |

**Inventory**

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| categories | `inventory_categories` | Item categories | Partial unique `lower(name)` |
| vendors | `inventory_vendors` | Suppliers, optional GSTIN/tax id | Partial unique tax id |
| items | `inventory_items` | SKU, unit, reorder level, stock on hand, weighted average cost, discontinued flag | Partial unique SKU. CHECK stock, reorder level and cost ≥ 0 |
| stock | `stock_movements` | **Append-only ledger** (RECEIPT, ISSUE, RETURN, ADJUSTMENT) with balance and average cost after each movement, numbered `STK-000001` | CHECK direction per type, balance ≥ 0. **A trigger rejects UPDATE and DELETE.** Movements lock the item row |

**Access (administration/access)**: who may act in the add-on modules beyond their role

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| access | `operator_roles` | A school-defined set of permission keys (`text[]`) from ONE add-on module (library, transport, hostel, hr, inventory) | Partial unique (tenant, module, `lower(name)`). CHECK 1–100 permissions, **every key starts with the role's module**. The service also checks each key is in the catalogue and not owner-only or self-service |
| access | `access_assignments` | OPERATOR (holds an operator role) or OWNER (acts as the module's administrator) for a user, with optional `valid_from`/`valid_to` (inclusive). Revoked rows stay as history, with `revoke_reason`: `REVOKED` (by hand) or `HANDOVER` (ended by a handover, which created the matching row for the person taking over) | CHECK operator role ↔ kind, dates in order. **No two not-revoked assignments of one role to one user share a day**: GiST exclusion constraint (btree_gist), plus the role's row lock. Ownerships: advisory lock per (module, user) |
| access | `role_policies` | A school's changes to one built-in role: permission keys taken away and keys added from the allowlist; no row = the built-in defaults | Partial unique (tenant, role) |

**Communication (communication/messaging)**: a school's own senders

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| messaging | `messaging_settings` | One row per school (created on first change; until then the platform's sender is used): its own SMS DLT registration and short name, its own WhatsApp number (access token encrypted, never returned), the email sender name and reply-to, routes per notification type | Unique (tenant) |
| messaging | `message_templates` | The school's registration of one catalogue template on one channel: DLT and gateway template ids for SMS, the approved name and language for WhatsApp; used only with the school's own sender | Unique (tenant, channel, template key) |

**Helpdesk (helpdesk)**: tickets raised by anyone signed in (D-89)

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| tickets | `helpdesk_tickets` | A query, request, complaint, grievance or suggestion: number `HD-0001`, category, priority, status (OPEN, IN_PROGRESS, ON_HOLD, RESOLVED, CLOSED, REOPENED, CANCELLED), raiser and their group, anonymous flag (an anonymous ticket stores no raiser: `raised_by` null and `reporter_token_hash`, the SHA-256 of the raiser's follow-up token, AUD-141), the student it is about, assignee, resolution, rating. Not tied to a year. The SLA columns are kept but unused (D-89) | Unique (tenant, number), unique reporter_token_hash. Indexed by raiser, category, assignee and status. CHECK a raiser, or anonymous with a token hash |
| tickets | `helpdesk_ticket_messages` | The conversation: public replies and internal notes (handlers only); `author_id` null on an anonymous raiser's replies | Indexed by (ticket, created). CHECK an author, or the raiser's |
| tickets | `helpdesk_ticket_events` | The activity timeline (created, assigned, status, transfer, priority, rating…), public or handlers only; no actor = the system | Indexed by (ticket, created) |
| categories | `helpdesk_categories` | What a ticket is about: who may raise in it, whether anonymity is allowed, order, enabled | Partial unique lower(name) |
| categories | `helpdesk_category_handlers` | The employees who work a category's tickets | Partial unique (category, user) |
| faqs | `helpdesk_faqs` | Questions and answers for an audience of raiser groups, optionally under a category; drafts seen by helpdesk managers only | Partial unique lower(question) |
| faqs | `helpdesk_faq_votes` | "Was this helpful?": one vote per person per FAQ | Partial unique (FAQ, user) |

**Privacy (privacy)**: retention schedule, purges, erasure, notices, consents (DECISIONS.md AR-C2B-*)

| Submodule | Table | Purpose | Key constraints |
|---|---|---|---|
| settings | `privacy_settings` | One row per school, created on first change: `retention` (days per data class the school changed; defaults in `privacy.constants.js`), `government_export_requires_consent`, `require_admission_consent`, the grievance officer (`grievance_officer_name/designation/email/phone`) and `grievance_response_days` (default 30) | Unique tenant |
| erasure | `statutory_records` | What a school must keep of an erased person: ADMISSION_REGISTER (student) or EMPLOYMENT_RECORD (teacher, staff), as **encrypted** JSON (`payload`, field encryption), with `subject_code` to find it and `retain_until` (retention classes `statutoryStudentRecords` / `statutoryEmployeeRecords`); ADMIN only | (tenant, subject); (tenant, retain_until) |
| erasure | `privacy_erasures` | One per erased person: subject type, id, user id and code, reason, reference, COMPLETED or PARTIAL (failed steps to re-run), counts per store, the statutory record, `via_erasure_id` (a parent erased with a student), who and when. Holds no erased value | (tenant, subject); (tenant, time). FK to the statutory record ON DELETE SET NULL |
| notices | `privacy_notices` | The school's privacy notice: DRAFT (one at a time, editable) or PUBLISHED (frozen, `version` 1, 2, 3…; the latest is in force). `from_template`: an unchanged copy of the product template (cannot be published) | Partial unique (tenant, version) |
| notices | `privacy_notice_acknowledgements` | Who acknowledged which version, when | Unique (notice, user) |
| consents | `consent_records` | **Append-only** decisions per child and purpose (CORE_EDUCATION, PHOTO_INTERNAL, PHOTO_PUBLICITY, MESSAGES_SMS/WHATSAPP/EMAIL, GOV_UDISE, GOV_APAAR): GIVEN / REFUSED / WITHDRAWN, by which parent, against which notice version, channel (admission form, paper form, portal, office), optional evidence file, who recorded it. The latest row of a purpose is its status. `students.apaar_consent_on` follows GOV_APAAR (kept for compatibility) | (tenant, student, purpose, time) |
| retention | `retention_purge_runs` | One row per data class per purge: days, cutoff, records removed, duration, error, SCHEDULE or MANUAL (and who). Counts only, never a person | (tenant, time) |

**Encrypted columns (AUD-065):** `students.pen`, `apaar_id`, `category`, `religion` (with `pen_digest` / `apaar_id_digest`, keyed HMAC digests, unique per school instead of the plain ids), `parents.annual_income_encrypted` (the numeric `annual_income` is no longer written), `transport_vehicles.driver_license_number`, besides `employee_salaries` bank account and PAN. Stored as `enc:v1:…`; the repositories decrypt, raw SQL readers call `studentService.openSensitive`.

`users.erased_at`: the person was erased (the row keeps "Erased <role> <code>", no contact details, no password). `students.optional_data_purged_at`: when the retention purge cleared the optional data of a student who left. The archive guard (`assert_academic_year_writable`) lets a transaction through only when it set `app.privacy_lifecycle` itself (erasure and purges).

### Relationships (core)

```mermaid
erDiagram
  tenants ||--o{ users : has
  users ||--o| staff_members : "profile"
  users ||--o| teachers : "profile"
  users ||--o| students : "profile"
  users ||--o| parents : "profile"
  students ||--o{ student_parents : ""
  parents ||--o{ student_parents : ""

  academic_years ||--o{ sections : ""
  classes ||--o{ sections : ""
  sections ||--o{ section_subjects : ""
  sections ||--o{ teacher_assignments : ""
  teachers ||--o{ teacher_assignments : ""
  sections ||--o{ student_enrollments : ""
  students ||--o{ student_enrollments : ""

  sections ||--o{ attendance_sessions : ""
  attendance_sessions ||--o{ attendance_records : ""
  students ||--o{ attendance_records : ""
  students ||--o{ student_leave_requests : ""
  sections ||--o{ attendance_free_periods : ""
  periods ||--o{ timetable_slots : ""
  sections ||--o{ timetable_slots : ""

  academic_years ||--o{ exams : ""
  exams ||--o{ exam_papers : ""
  exam_papers ||--o{ marks : ""
  students ||--o{ marks : ""
  grade_scales ||--o{ grade_bands : ""

  sections ||--o{ homework_assignments : ""
  homework_assignments ||--o{ homework_submissions : ""
  students ||--o{ homework_submissions : ""

  fee_structures ||--o{ fee_structure_items : ""
  fee_structures ||--o{ fee_structure_plans : ""
  installment_plans ||--o{ fee_structure_plans : ""
  installment_plans ||--o{ plan_installments : ""
  plan_installments ||--o{ invoices : ""
  students ||--o{ student_installment_plans : ""
  late_fee_rules ||--o{ late_fee_slabs : ""
  late_fee_rules ||--o{ fee_structures : ""
  students ||--o{ invoices : ""
  invoices ||--o{ invoice_lines : ""
  invoices ||--o{ payments : ""
  concessions ||--o{ student_concessions : ""
  invoice_lines ||--o{ invoice_line_concessions : ""
  students ||--o| student_credit_balances : ""
  payments ||--o{ student_credit_entries : ""
  payments ||--o{ payment_refunds : ""
  journal_entries ||--o{ journal_lines : ""
  ledger_accounts ||--o{ journal_lines : ""
  fee_heads ||--o| ledger_accounts : ""
```

`tenant_id` on every table is omitted from the diagram for readability.

---

## MongoDB collections

| Collection | Model | Purpose | Indexes |
|---|---|---|---|
| `auditlogs` | `common/audit/auditLog.model.js` | One document per successful write: who (`userId`, `role`, and `actor: { name, role }` as they were at the time), which permission (e.g. `users.students.admit`) with its `module` (`users`; from the path when there is no permission) and `action` (the catalogue label), the `summary` (the response's message), which record (`entityId`), method, path, status, and the minimised body (`payloadPolicy: fields-v1`: every field name, values only for ids, codes, amounts, dates and flags; the rest `[redacted]`; secrets removed, long arrays summarized). `retainUntil`: removed after it (TTL). Sign-in events are documents of module `auth`. Written after the response; a failure never breaks the request. Read-only: the central log and each module's activity tab | (tenant, entity, time); (tenant, user, time); (tenant, permission, time); (tenant, module, time); TTL on `retainUntil` |
| `notifications` | `communication/notifications` | One per recipient: in-app inbox (read state) plus delivery status per channel (EMAIL, SMS) | (tenant, user, time); (tenant, user, readAt); (tenant, type, data.announcementId): announcement delivery reports; unique (tenant, onceKey) where set |
| `announcements` | `communication/announcements` | Circulars with audience rules (everyone, roles, classes, sections), draft → published | (tenant, status, time) |
| `importjobs` | `administration/imports` | CSV import progress and per-row errors | (tenant, time) |
| `storedfiles` | `files/documents` | Upload metadata: owner, category, `documentType` for student and staff files (BIRTH_CERTIFICATE, TRANSFER_CERTIFICATE, ADDRESS_PROOF, IDENTITY_DOCUMENT, PHOTOGRAPH, MEDICAL, QUALIFICATION, OTHER; access and retention follow it), content type, size, storage key (`<tenant>/<owner>/<id>/<uuid>.<ext>`, never the file's name; never returned), uploader | (tenant, owner type, owner id, time) |
| `jobclaims` | `common/jobs/claims.js` | Once-only side effects (results published, absence alert sent today, a teacher reminded of the day's missing registers) | Unique `key`; TTL 90 days |
| `lowattendanceflags` | `academics/attendance` | Whether a student was last seen under the school's low-attendance threshold in a year, so teachers and parents are alerted once when it turns on | Unique (tenant, year, student); (tenant, year, below) |
| `report_snapshots` | `academics/report-cards` | A student's report card exactly as published, one per publication version: student, policy (with its settings), the report body (subjects, grades, GPA/CGPA, grace, result, ranks). **Write-once** (never updated or deleted; visibility lives in `result_publications`) and HMAC-**sealed**: the publication row lists every seal (`snapshot_seals`), so edits, forgeries and deletions are detected on read. The portal and its PDFs read these, never live marks | Unique (tenant, publication, student); (tenant, kind, source, version); (tenant, student, year, publishedAt) |

IDs in Mongo documents are the **PostgreSQL UUIDs** stored as strings. There are no cross-database foreign keys; PostgreSQL stays the source of truth. File bytes live in object storage (S3 or local disk), never in a database.

---

## Changing the schema

1. Edit or add a `models/*.schema.js` file in the owning submodule, and register new files in `src/database.schema.js`.
2. `npm run db:generate -- --name <short_description>` writes a SQL file to `migrations/`. Review it. CI fails if a model changed without a migration.
3. `npm run db:migrate` applies it. It also runs on every deploy, through the `migrate` one-off.
4. Keep releases backwards compatible for one version: expand → migrate → contract (see [OPERATIONS.md](OPERATIONS.md#migrations)).
5. Update this document.
