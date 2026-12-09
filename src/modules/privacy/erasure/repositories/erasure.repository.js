import { sql } from "drizzle-orm";
import { createRepository } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { ERASED_FIRST_NAME, ERASED_TEXT } from "../../shared/constants/privacy.constants.js";
import { affected } from "../../shared/utils/lifecycle.util.js";
import { privacyErasures, statutoryRecords } from "../models/erasure.schema.js";
import { plural } from "../../../../common/utils/format.util.js";

/* The PostgreSQL side of erasing a person: what is read to keep a statutory record, and what
   is removed or overwritten. Run inside lifecycleTransaction (archived years included). All of
   it is here, table by table, so what an erasure touches can be reviewed in one file
   (DECISIONS.md AR-C2B-3). Raw SQL on purpose: it reaches rows of every module, including
   soft-deleted ones, which the modules' repositories never return. */

export const erasureRepository = createRepository({ table: privacyErasures, queryKey: "privacyErasures" });
export const statutoryRecordRepository = createRepository({ table: statutoryRecords, queryKey: "statutoryRecords" });

const rows = async (dbc, query) => (await dbc.execute(query)).rows;
const list = ids =>
  sql.join(
    ids.map(id => sql`${id}`),
    sql`, `
  );
const run = async (dbc, query) => affected(await dbc.execute(query));

/* The subject, whatever its state (left, deactivated, already erased) */
const SUBJECTS = {
  STUDENT: sql`SELECT s.id, s.user_id AS "userId", s.student_code AS code, u.erased_at AS "erasedAt", u.is_active AS "accountActive"
               FROM students s JOIN users u ON u.id = s.user_id`,
  PARENT: sql`SELECT p.id, p.user_id AS "userId", p.parent_code AS code, u.erased_at AS "erasedAt", u.is_active AS "accountActive"
              FROM parents p JOIN users u ON u.id = p.user_id`,
  TEACHER: sql`SELECT t.id, t.user_id AS "userId", t.employee_code AS code, u.erased_at AS "erasedAt", u.is_active AS "accountActive"
               FROM teachers t JOIN users u ON u.id = t.user_id`,
  STAFF: sql`SELECT m.id, m.user_id AS "userId", m.employee_code AS code, u.erased_at AS "erasedAt", u.is_active AS "accountActive"
             FROM staff_members m JOIN users u ON u.id = m.user_id`
};
const ALIAS = { STUDENT: sql`s`, PARENT: sql`p`, TEACHER: sql`t`, STAFF: sql`m` };

export const erasureSql = {
  findSubject: async (tenantId, subjectType, subjectId, dbc = db) =>
    (
      await rows(
        dbc,
        sql`${SUBJECTS[subjectType]} WHERE ${ALIAS[subjectType]}.tenant_id = ${tenantId} AND ${ALIAS[subjectType]}.id = ${subjectId}`
      )
    )[0] ?? null,

  /* Reasons a student cannot be erased yet */
  studentBlockers: async (tenantId, studentId, dbc = db) => {
    const [state] = await rows(
      dbc,
      sql`
      SELECT
        (SELECT count(*)::int FROM student_enrollments e
          WHERE e.student_id = ${studentId} AND e.is_active AND e.status = 'ACTIVE') AS "activeEnrollments",
        (SELECT count(*)::int FROM invoices i
          WHERE i.tenant_id = ${tenantId} AND i.student_id = ${studentId} AND i.is_active
            AND i.status IN ('ISSUED', 'PARTIALLY_PAID') AND coalesce(i.balance, 0) > 0) AS "unpaidInvoices",
        (SELECT count(*)::int FROM library_loans l JOIN students s ON s.user_id = l.borrower_user_id
          WHERE s.id = ${studentId} AND l.is_active AND l.status = 'ISSUED') AS "openLoans"`
    );
    return [
      state.activeEnrollments &&
        "The student is still enrolled. Mark them as left (their enrolment) before erasing their data.",
      state.unpaidInvoices &&
        `${plural(state.unpaidInvoices, "invoice")} still ${state.unpaidInvoices === 1 ? "has" : "have"} a balance. Settle or cancel them first: fee records are kept, dues are not written off by an erasure.`,
      state.openLoans &&
        `${plural(state.openLoans, "library book")} ${state.openLoans === 1 ? "is" : "are"} still issued to the student.`
    ].filter(Boolean);
  },

  /* Children linked to a parent who are not erased (other than `exceptStudentId`) */
  livingChildren: (parentId, exceptStudentId, dbc = db) =>
    rows(
      dbc,
      sql`
      SELECT s.id, s.student_code AS code FROM student_parents sp
      JOIN students s ON s.id = sp.student_id JOIN users u ON u.id = s.user_id
      WHERE sp.parent_id = ${parentId} AND sp.is_active AND u.erased_at IS NULL
        ${exceptStudentId ? sql`AND s.id <> ${exceptStudentId}` : sql``}`
    ),

  /* Active parents of a student */
  parentsOf: (studentId, dbc = db) =>
    rows(
      dbc,
      sql`
      SELECT p.id, sp.relation, u.first_name AS "firstName", u.middle_name AS "middleName", u.last_name AS "lastName",
             u.erased_at AS "erasedAt"
      FROM student_parents sp JOIN parents p ON p.id = sp.parent_id JOIN users u ON u.id = p.user_id
      WHERE sp.student_id = ${studentId} AND sp.is_active`
    ),

  /* What an admission register entry needs, read before anything is erased */
  admissionRegisterOf: async (studentId, dbc) => {
    const [student] = await rows(
      dbc,
      sql`
      SELECT s.student_code AS "studentCode", s.admission_number AS "admissionNumber",
             s.admission_date::text AS "admissionDate",
             u.first_name AS "firstName", u.middle_name AS "middleName", u.last_name AS "lastName",
             u.gender, u.dob::text AS dob
      FROM students s JOIN users u ON u.id = s.user_id WHERE s.id = ${studentId}`
    );
    const enrolments = await rows(
      dbc,
      sql`
      SELECT y.year_name AS "academicYear", c.class_name AS "className", sec.section_name AS "sectionName",
             e.roll_number AS "rollNumber", e.admission_type AS "admissionType", e.status,
             e.created_at::date::text AS "enrolledOn", e.updated_at::date::text AS "lastChangedOn"
      FROM student_enrollments e JOIN academic_years y ON y.id = e.academic_year_id
      JOIN sections sec ON sec.id = e.section_id JOIN classes c ON c.id = sec.class_id
      WHERE e.student_id = ${studentId} ORDER BY y.start_date`
    );
    const certificates = await rows(
      dbc,
      sql`
      SELECT type, serial_number AS "serialNumber", status, issued_at::date::text AS "issuedOn"
      FROM certificates WHERE student_id = ${studentId} ORDER BY issued_at`
    );
    const parents = (await erasureSql.parentsOf(studentId, dbc)).map(p => ({
      relation: p.relation,
      name: [p.firstName, p.middleName, p.lastName].filter(Boolean).join(" ")
    }));
    return { student, parents, enrolments, certificates };
  },

  /* What a service record needs */
  employmentRecordOf: async (subjectType, subjectId, dbc) => {
    const table = subjectType === "TEACHER" ? sql`teachers` : sql`staff_members`;
    const [person] = await rows(
      dbc,
      sql`
      SELECT x.employee_code AS "employeeCode", x.joining_date::text AS "joiningDate",
             ${subjectType === "TEACHER" ? sql`NULL` : sql`x.designation`} AS designation,
             u.role, u.first_name AS "firstName", u.middle_name AS "middleName", u.last_name AS "lastName",
             u.gender, u.dob::text AS dob, x.created_at::date::text AS "recordedOn"
      FROM ${table} x JOIN users u ON u.id = x.user_id WHERE x.id = ${subjectId}`
    );
    const payslips = await rows(
      dbc,
      sql`
      SELECT p.month, p.payslip_number AS "payslipNumber" FROM payslips p
      JOIN ${table} x ON x.user_id = p.user_id WHERE x.id = ${subjectId} ORDER BY p.month`
    );
    return { person, payslips };
  },

  /* The account: a placeholder name, no contact details, no password, signed out */
  anonymiseUser: (userId, label, dbc) =>
    run(
      dbc,
      sql`
      UPDATE users SET first_name = ${ERASED_FIRST_NAME}, middle_name = NULL, last_name = ${label},
             email = ${`erased-${userId}@erased.invalid`}, phone = NULL, gender = NULL, dob = NULL, address = NULL,
             password_hash = NULL, password_changed_at = NULL, last_login_at = NULL,
             is_active = false, status = 'INACTIVE', erased_at = now(), updated_at = now()
      WHERE id = ${userId}`
    ),

  /* Sign-in traces: sessions (IP, browser) and links */
  removeSignIns: async (userId, dbc) => ({
    sessions: await run(dbc, sql`DELETE FROM auth_sessions WHERE user_id = ${userId}`),
    signInLinks: await run(dbc, sql`DELETE FROM auth_tokens WHERE user_id = ${userId}`)
  }),

  /* Tickets the person raised or (a student) that are about them: text overwritten, attachments
     listed for removal. -> { tickets, messages, ticketIds, messageIds } */
  redactTickets: async ({ userId, studentId }, dbc) => {
    const ticketIds = (
      await rows(
        dbc,
        sql`SELECT id FROM helpdesk_tickets WHERE raised_by = ${userId}
            ${studentId ? sql`OR student_id = ${studentId}` : sql``}`
      )
    ).map(r => r.id);
    const authored = (await rows(dbc, sql`SELECT id FROM helpdesk_ticket_messages WHERE author_id = ${userId}`)).map(
      r => r.id
    );
    let messageIds = authored;
    if (ticketIds.length) {
      const onTickets = (
        await rows(dbc, sql`SELECT id FROM helpdesk_ticket_messages WHERE ticket_id IN (${list(ticketIds)})`)
      ).map(r => r.id);
      messageIds = [...new Set([...authored, ...onTickets])];
      await run(
        dbc,
        sql`
        UPDATE helpdesk_tickets SET subject = ${ERASED_TEXT}, description = ${ERASED_TEXT},
               resolution_note = CASE WHEN resolution_note IS NULL THEN NULL ELSE ${ERASED_TEXT} END,
               cancel_reason = CASE WHEN cancel_reason IS NULL THEN NULL ELSE ${ERASED_TEXT} END,
               rating_comment = NULL, student_id = NULL, updated_at = now()
        WHERE id IN (${list(ticketIds)})`
      );
      await run(
        dbc,
        sql`UPDATE helpdesk_ticket_events SET details = '{}'::jsonb WHERE ticket_id IN (${list(ticketIds)})`
      );
    }
    if (messageIds.length) {
      await run(dbc, sql`UPDATE helpdesk_ticket_messages SET body = ${ERASED_TEXT} WHERE id IN (${list(messageIds)})`);
    }
    return { tickets: ticketIds.length, messages: messageIds.length, ticketIds, messageIds };
  },

  /* A student's own records. Kept: enrolments, attendance marks, marks, fees, ledger,
     certificates, library and transport history (ids, dates, amounts); their free text goes. */
  eraseStudentRows: async (studentId, dbc) => {
    const submissionIds = (
      await rows(dbc, sql`SELECT id FROM homework_submissions WHERE student_id = ${studentId}`)
    ).map(r => r.id);
    const counts = {
      profile: await run(
        dbc,
        sql`
        UPDATE students SET blood_group = NULL, category = NULL, religion = NULL, pen = NULL, apaar_id = NULL,
               pen_digest = NULL, apaar_id_digest = NULL,
               apaar_consent_on = NULL, mother_tongue = NULL, description = NULL, no_guardian_reason = NULL,
               is_active = false, updated_at = now()
        WHERE id = ${studentId}`
      ),
      behaviourNotes: await run(
        dbc,
        sql`DELETE FROM behaviour_notes WHERE remark_id IN (SELECT id FROM behaviour_remarks WHERE student_id = ${studentId})`
      ),
      behaviourFollowUps: await run(dbc, sql`DELETE FROM behaviour_follow_ups WHERE student_id = ${studentId}`),
      behaviourRemarks: await run(dbc, sql`DELETE FROM behaviour_remarks WHERE student_id = ${studentId}`),
      leaveRequests: await run(dbc, sql`DELETE FROM student_leave_requests WHERE student_id = ${studentId}`),
      holisticProgress: await run(dbc, sql`DELETE FROM holistic_progress_records WHERE student_id = ${studentId}`),
      admitCards: await run(dbc, sql`DELETE FROM admit_cards WHERE student_id = ${studentId}`),
      eligibilityExemptions: await run(
        dbc,
        sql`UPDATE exam_eligibility_exemptions SET reason = ${ERASED_TEXT} WHERE student_id = ${studentId}`
      ),
      diaryNotes: await run(dbc, sql`UPDATE diary_signatures SET parent_note = NULL WHERE student_id = ${studentId}`),
      attendanceRemarks: await run(
        dbc,
        sql`UPDATE attendance_records SET remarks = NULL WHERE student_id = ${studentId} AND remarks IS NOT NULL`
      ),
      markRemarks:
        (await run(dbc, sql`UPDATE marks SET remarks = NULL WHERE student_id = ${studentId} AND remarks IS NOT NULL`)) +
        (await run(
          dbc,
          sql`UPDATE assessment_marks SET remarks = NULL WHERE student_id = ${studentId} AND remarks IS NOT NULL`
        )),
      homeworkSubmissions: await run(
        dbc,
        sql`UPDATE homework_submissions SET content = NULL, feedback = NULL WHERE student_id = ${studentId}`
      ),
      enrolmentNotes: await run(
        dbc,
        sql`UPDATE student_enrollments SET description = NULL WHERE student_id = ${studentId} AND description IS NOT NULL`
      ),
      transportNotes: await run(
        dbc,
        sql`UPDATE transport_assignments SET notes = NULL WHERE student_id = ${studentId} AND notes IS NOT NULL`
      ),
      hostelNotes:
        (await run(
          dbc,
          sql`UPDATE hostel_allocations SET notes = NULL WHERE student_id = ${studentId} AND notes IS NOT NULL`
        )) +
        (await run(
          dbc,
          sql`UPDATE hostel_resource_assignments SET notes = NULL WHERE student_id = ${studentId} AND notes IS NOT NULL`
        )),
      parentLinks: await run(
        dbc,
        sql`UPDATE student_parents SET is_active = false, updated_at = now() WHERE student_id = ${studentId} AND is_active`
      )
    };
    return { counts, submissionIds };
  },

  eraseParentRows: async (parentId, userId, dbc) => ({
    profile: await run(
      dbc,
      sql`UPDATE parents SET occupation = NULL, annual_income = NULL, annual_income_encrypted = NULL, description = NULL, is_active = false, updated_at = now()
          WHERE id = ${parentId}`
    ),
    parentLinks: await run(
      dbc,
      sql`UPDATE student_parents SET is_active = false, updated_at = now() WHERE parent_id = ${parentId} AND is_active`
    ),
    diaryNotes: await run(dbc, sql`UPDATE diary_signatures SET parent_note = NULL WHERE signed_by = ${userId}`)
  }),

  /* An employee's own records. Kept: payslips and payroll runs as issued (statutory wage
     records; they hold masked bank and PAN only), attendance marks and leave dates. */
  eraseEmployeeRows: async (subjectType, subjectId, userId, dbc) => {
    const table = subjectType === "TEACHER" ? sql`teachers` : sql`staff_members`;
    return {
      profile: await run(
        dbc,
        sql`UPDATE ${table} SET qualification = NULL, blood_group = NULL, description = NULL, is_active = false,
                   updated_at = now() WHERE id = ${subjectId}`
      ),
      bankDetails: await run(
        dbc,
        sql`UPDATE employee_salaries SET bank_account_number = NULL, pan_number = NULL, bank_ifsc = NULL, notes = NULL
            WHERE user_id = ${userId}`
      ),
      leaveReasons: await run(
        dbc,
        sql`UPDATE leave_requests SET reason = ${ERASED_TEXT},
                   decision_note = CASE WHEN decision_note IS NULL THEN NULL ELSE ${ERASED_TEXT} END,
                   cancel_reason = CASE WHEN cancel_reason IS NULL THEN NULL ELSE ${ERASED_TEXT} END
            WHERE user_id = ${userId}`
      ),
      attendanceRemarks: await run(
        dbc,
        sql`UPDATE staff_attendance SET remarks = NULL WHERE user_id = ${userId} AND remarks IS NOT NULL`
      )
    };
  },

  nameOf: async (userId, dbc) =>
    (
      await rows(
        dbc,
        sql`SELECT first_name AS "firstName", middle_name AS "middleName", last_name AS "lastName" FROM users WHERE id = ${userId}`
      )
    )[0] ?? null,

  /* Statutory records of a kind whose time is up */
  purgeStatutory: (tenantId, kind, today) =>
    run(
      db,
      sql`DELETE FROM statutory_records WHERE tenant_id = ${tenantId} AND kind = ${kind} AND retain_until < ${today}`
    )
};
