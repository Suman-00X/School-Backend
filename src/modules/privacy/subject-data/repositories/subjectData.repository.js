import { sql } from "drizzle-orm";
import { queryRows } from "../../../../common/database/sql.js";

/* What the school holds about one person, table by table (AUD-122, PRIV-005): the read model of
   "the data held about me / my child". Plain SQL over every module's tables (one place to keep
   the inventory complete), always for one person's ids. Staff-only records (behaviour remarks
   marked staff-only, private notes) are left out by design (DECISIONS.md AR-C2B-8). */

const one = async query => (await queryRows(query))[0] ?? null;

export const subjectDataRepository = {
  account: userId =>
    one(sql`
      SELECT first_name AS "firstName", middle_name AS "middleName", last_name AS "lastName", email, phone, gender,
             dob::text AS dob, address, role, status, created_at AS "createdAt", last_login_at AS "lastLoginAt"
      FROM users WHERE id = ${userId}`),

  /* The student's profile as stored (PEN, APAAR id, category and religion still encrypted:
     the service opens them) */
  student: studentId =>
    one(sql`
      SELECT id, user_id AS "userId", student_code AS "studentCode", admission_number AS "admissionNumber",
             admission_date::text AS "admissionDate", blood_group AS "bloodGroup", category, religion, pen,
             apaar_id AS "apaarId", apaar_consent_on::text AS "apaarConsentOn", mother_tongue AS "motherTongue",
             description, no_guardian_reason AS "noGuardianReason"
      FROM students WHERE id = ${studentId}`),

  parentsOf: studentId =>
    queryRows(sql`
      SELECT sp.relation, sp.is_primary_contact AS "isPrimaryContact",
             u.first_name AS "firstName", u.last_name AS "lastName", u.email, u.phone
      FROM student_parents sp JOIN parents p ON p.id = sp.parent_id JOIN users u ON u.id = p.user_id
      WHERE sp.student_id = ${studentId} AND sp.is_active`),

  enrolments: studentId =>
    queryRows(sql`
      SELECT y.year_name AS "academicYear", c.class_name AS "className", s.section_name AS "sectionName",
             e.roll_number AS "rollNumber", e.admission_type AS "admissionType", e.status
      FROM student_enrollments e JOIN academic_years y ON y.id = e.academic_year_id
      JOIN sections s ON s.id = e.section_id JOIN classes c ON c.id = s.class_id
      WHERE e.student_id = ${studentId} AND e.is_active ORDER BY y.start_date`),

  attendance: studentId =>
    queryRows(sql`
      SELECT y.year_name AS "academicYear", a.status, count(*)::int AS days
      FROM attendance_records a JOIN academic_years y ON y.id = a.academic_year_id
      WHERE a.student_id = ${studentId} AND a.is_active
      GROUP BY y.year_name, y.start_date, a.status ORDER BY y.start_date, a.status`),

  marks: studentId =>
    queryRows(sql`
      SELECT x.exam_name AS exam, sub.subject_name AS subject, m.marks_obtained AS "marksObtained",
             p.max_marks AS "maxMarks", m.grade, m.is_absent AS absent
      FROM marks m JOIN exam_papers p ON p.id = m.exam_paper_id JOIN exams x ON x.id = p.exam_id
      JOIN subjects sub ON sub.id = p.subject_id
      WHERE m.student_id = ${studentId} AND m.is_active ORDER BY x.start_date, sub.subject_name`),

  behaviour: studentId =>
    queryRows(sql`
      SELECT r.occurred_on::text AS "occurredOn", r.kind, r.severity, c.label AS category, r.remark,
             r.action_taken AS "actionTaken", r.points
      FROM behaviour_remarks r LEFT JOIN behaviour_categories c ON c.id = r.category_id
      WHERE r.student_id = ${studentId} AND r.is_active AND NOT r.staff_only ORDER BY r.occurred_on`),

  leaveRequests: studentId =>
    queryRows(sql`
      SELECT from_date::text AS "fromDate", to_date::text AS "toDate", reason_category AS "reasonCategory", reason, status
      FROM student_leave_requests WHERE student_id = ${studentId} AND is_active ORDER BY from_date`),

  invoices: studentId =>
    queryRows(sql`
      SELECT invoice_number AS "invoiceNumber", issue_date::text AS "issueDate", due_date::text AS "dueDate",
             total, amount_paid AS "amountPaid", balance, status
      FROM invoices WHERE student_id = ${studentId} AND is_active ORDER BY issue_date`),

  payments: studentId =>
    queryRows(sql`
      SELECT receipt_number AS "receiptNumber", paid_at AS "paidAt", amount, method, status
      FROM payments WHERE student_id = ${studentId} AND is_active ORDER BY paid_at`),

  libraryLoans: userId =>
    queryRows(sql`
      SELECT b.title, l.issued_on::text AS "issuedOn", l.due_date::text AS "dueDate", l.returned_on::text AS "returnedOn",
             l.status, l.fine_outstanding AS "fineOutstanding"
      FROM library_loans l JOIN library_books b ON b.id = l.book_id
      WHERE l.borrower_user_id = ${userId} AND l.is_active ORDER BY l.issued_on`),

  transport: studentId =>
    queryRows(sql`
      SELECT r.name AS route, st.name AS stop, a.direction, a.start_date::text AS "startDate", a.end_date::text AS "endDate", a.status
      FROM transport_assignments a JOIN transport_routes r ON r.id = a.route_id
      LEFT JOIN transport_route_stops st ON st.id = a.stop_id
      WHERE a.student_id = ${studentId} AND a.is_active ORDER BY a.start_date`),

  hostel: studentId =>
    queryRows(sql`
      SELECT h.name AS hostel, rm.room_number AS room, a.bed_number AS bed, a.from_date::text AS "fromDate",
             a.to_date::text AS "toDate", a.status
      FROM hostel_allocations a JOIN hostels h ON h.id = a.hostel_id LEFT JOIN hostel_rooms rm ON rm.id = a.room_id
      WHERE a.student_id = ${studentId} AND a.is_active ORDER BY a.from_date`),

  ticketsOf: ({ userId, studentId }) =>
    queryRows(sql`
      SELECT ticket_number AS "ticketNumber", type, subject, status, created_at AS "createdAt"
      FROM helpdesk_tickets
      WHERE is_active AND (raised_by = ${userId} ${studentId ? sql`OR student_id = ${studentId}` : sql``})
      ORDER BY created_at`),

  /* Employees: profile, leave, attendance, payslips (masked bank and PAN, as issued) */
  employee: userId =>
    one(sql`
      SELECT coalesce(t.employee_code, m.employee_code) AS "employeeCode", m.designation, m.department,
             coalesce(t.qualification, m.qualification) AS qualification,
             coalesce(t.joining_date, m.joining_date)::text AS "joiningDate",
             coalesce(t.blood_group, m.blood_group) AS "bloodGroup"
      FROM users u LEFT JOIN teachers t ON t.user_id = u.id LEFT JOIN staff_members m ON m.user_id = u.id
      WHERE u.id = ${userId}`),

  staffLeave: userId =>
    queryRows(sql`
      SELECT lt.name AS "leaveType", l.from_date::text AS "fromDate", l.to_date::text AS "toDate", l.days, l.reason, l.status
      FROM leave_requests l JOIN leave_types lt ON lt.id = l.leave_type_id
      WHERE l.user_id = ${userId} AND l.is_active ORDER BY l.from_date`),

  staffAttendance: userId =>
    queryRows(sql`
      SELECT to_char(date, 'YYYY-MM') AS month, status, count(*)::int AS days
      FROM staff_attendance WHERE user_id = ${userId} AND is_active
      GROUP BY 1, 2 ORDER BY 1, 2`),

  payslips: userId =>
    queryRows(sql`
      SELECT month, payslip_number AS "payslipNumber", gross_pay AS "grossPay", total_deductions AS "totalDeductions",
             net_pay AS "netPay", bank_account_masked AS "bankAccount", pan_masked AS pan
      FROM payslips WHERE user_id = ${userId} ORDER BY month`),

  /* A parent's own profile (income decrypted by the service) */
  parent: userId =>
    one(sql`
      SELECT parent_code AS "parentCode", occupation, annual_income::text AS "annualIncome",
             annual_income_encrypted AS "annualIncomeEncrypted", description
      FROM parents WHERE user_id = ${userId}`)
};
