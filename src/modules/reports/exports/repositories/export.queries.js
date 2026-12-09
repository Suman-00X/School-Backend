import { sql } from "drizzle-orm";
import { onLocalDays, queryRows } from "../../../../common/database/sql.js";

/* Flat rows for spreadsheet exports (read model, tenant-filtered) */

/* When a payment's receipt was issued: entered at the counter, or confirmed by the gateway */
/* Indexed as payments_recorded_at_idx (migration 0085): keep the expression the same */
const RECORDED_AT = sql.raw("CASE WHEN p.method = 'ONLINE' THEN p.paid_at ELSE p.created_at END");

export const exportQueries = {
  /* Students of the year with section, roll number and primary parent contact (at most limit) */
  studentRoster: (tenantId, academicYearId, { limit }) =>
    queryRows(sql`
      SELECT st.student_code AS "studentCode", st.admission_number AS "admissionNumber",
             u.first_name AS "firstName", u.last_name AS "lastName", u.email, u.phone, u.gender, u.dob::text AS dob,
             c.class_name AS "className", s.section_name AS "sectionName", e.roll_number AS "rollNumber", e.status,
             pu.first_name || ' ' || pu.last_name AS "parentName", pu.phone AS "parentPhone", pu.email AS "parentEmail"
      FROM student_enrollments e
      JOIN students st ON st.id = e.student_id
      JOIN users u ON u.id = st.user_id
      JOIN sections s ON s.id = e.section_id
      JOIN classes c ON c.id = s.class_id
      LEFT JOIN LATERAL (
        SELECT p.user_id FROM student_parents sp JOIN parents p ON p.id = sp.parent_id
        WHERE sp.student_id = st.id AND sp.is_active ORDER BY sp.is_primary_contact DESC, sp.created_at LIMIT 1
      ) primary_parent ON true
      LEFT JOIN users pu ON pu.id = primary_parent.user_id
      WHERE e.tenant_id = ${tenantId} AND e.academic_year_id = ${academicYearId} AND e.is_active
      ORDER BY c.class_order, s.section_name, e.roll_number
      LIMIT ${limit}`),

  /* Every mark of a section in a range (day, session and period registers) */
  attendanceMarks: (tenantId, sectionId, from, to) =>
    queryRows(sql`
      SELECT student_id AS "studentId", date::text AS date, kind, period_number AS "periodNumber", status
      FROM attendance_records
      WHERE tenant_id = ${tenantId} AND section_id = ${sectionId} AND is_active
        AND date BETWEEN ${from}::date AND ${to}::date
      ORDER BY date, period_number`),

  /* Receipts by the day they were recorded (the counter's day-end: every receipt issued that
     day, whatever date it carries), with the date paid. A counter payment is recorded when
     it is entered; an online one when the gateway confirmed it. The days are compared as the
     moments the school's first and last day begin and end (AUD-086), not by converting every
     row's time. At most limit rows. */
  feeCollections: (tenantId, from, to, timezone, { limit }) =>
    queryRows(sql`
      SELECT p.receipt_number AS "receiptNumber", (p.paid_at AT TIME ZONE ${timezone})::date::text AS "paidOn",
             (${RECORDED_AT} AT TIME ZONE ${timezone})::date::text AS "recordedOn",
             p.amount::float AS amount, p.excess_amount::float AS "keptAsCredit",
             p.refunded_amount::float AS refunded, p.method, p.reference,
             p.gateway_payment_id AS "gatewayPaymentId", i.invoice_number AS "invoiceNumber",
             st.admission_number AS "admissionNumber", u.first_name || ' ' || u.last_name AS "studentName",
             p.backdate_reason AS "backdateReason"
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      JOIN students st ON st.id = p.student_id
      JOIN users u ON u.id = st.user_id
      WHERE p.tenant_id = ${tenantId} AND p.status = 'SUCCEEDED' AND p.is_active
        AND ${onLocalDays(RECORDED_AT, from, to, timezone)}
      ORDER BY ${RECORDED_AT}
      LIMIT ${limit}`)
};
