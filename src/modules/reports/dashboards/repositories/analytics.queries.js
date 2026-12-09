import { sql } from "drizzle-orm";
import { inLocalMonth, onLocalDays, queryRows } from "../../../../common/database/sql.js";

/* Read-only aggregate SQL for dashboards. Reads other modules' tables directly
   (read model): every query is filtered by tenant and active rows. */

const first = async query => (await queryRows(query))[0] ?? {};
const num = value => (value === null || value === undefined ? 0 : Number(value));

const PAID_AT = sql.raw("paid_at");

/* When a refund's money went out: executed (approved), else reported by the gateway */
/* Indexed as payment_refunds_refunded_at_idx (migration 0085): keep the expression the same */
const REFUNDED_AT = sql.raw("coalesce(approved_at, processed_at, created_at)");

/* Attended weight per status (same rule as academics: LATE = 1, HALF_DAY = 0.5, EXCUSED not counted) */
const WEIGHT = sql.raw("CASE r.status WHEN 'PRESENT' THEN 1 WHEN 'LATE' THEN 1 WHEN 'HALF_DAY' THEN 0.5 ELSE 0 END");
const percent = (attended, countable) =>
  num(countable) > 0 ? Math.round((num(attended) / num(countable)) * 1000) / 10 : null;

/* The registers of [from, to] fall into two kinds of section day (academics/attendance):
   - a plain day, with only the day register: each mark is the student's day (one per
     student and section: a mark always belongs to a register, and a register with no mark
     left is closed), so its marks are totalled as they are, with no grouping by day;
   - a mixed day, with a forenoon/afternoon or period register: the student's marks are
     grouped into one day first (a period-wise day counts 1, present when the school's
     threshold of its marked periods was attended).
   In day units for every mode: a DAY mark counts 1; a FORENOON or AFTERNOON mark 0.5.
   EXCUSED is left out. periodsAttended/periodsCountable keep the period detail.
   Load test (docs/PERFORMANCE.md): most schools take one register a day, and grouping a
   year of marks by student and day (324,000 at 1,500 students) took most of the time. */
const recordsIn = (tenantId, academicYearId, from, to) => sql`
  r.tenant_id = ${tenantId} AND r.academic_year_id = ${academicYearId} AND r.is_active
  AND r.date BETWEEN ${from}::date AND ${to}::date`;

const IN_MIXED_DAY = sql.raw("EXISTS (SELECT 1 FROM mixed m WHERE m.section_id = r.section_id AND m.date = r.date)");

/* WITH threshold, mixed (the mixed section days), plain (one row per plain day mark: credit,
   countable) and mixed_days (one row per student and mixed day) */
const dayParts = (tenantId, academicYearId, from, to) => sql`
  WITH threshold AS (
    SELECT coalesce((SELECT period_presence_threshold FROM attendance_policies
                     WHERE tenant_id = ${tenantId} AND is_active), 50) AS pct
  ), mixed AS (
    SELECT DISTINCT section_id, date FROM attendance_sessions
    WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND is_active
      AND date BETWEEN ${from}::date AND ${to}::date AND kind <> 'DAY'
  ), plain AS NOT MATERIALIZED (
    SELECT r.student_id, r.section_id, r.date, ${WEIGHT} AS credit,
           CASE WHEN r.status <> 'EXCUSED' THEN 1 ELSE 0 END AS countable
    FROM attendance_records r
    WHERE ${recordsIn(tenantId, academicYearId, from, to)} AND NOT ${IN_MIXED_DAY}
  ), mixed_days AS (
    SELECT m.student_id, m.section_id, m.date, m.periods_attended, m.periods_countable,
           m.session_credit + CASE WHEN m.periods_countable > 0
                                    AND 100 * m.periods_attended >= (SELECT pct FROM threshold) * m.periods_countable
                               THEN 1 ELSE 0 END AS credit,
           m.session_countable + CASE WHEN m.periods_countable > 0 THEN 1 ELSE 0 END AS countable
    FROM (
      SELECT r.student_id, r.section_id, r.date,
             coalesce(sum(${WEIGHT}) FILTER (WHERE r.kind = 'DAY'), 0)
               + 0.5 * coalesce(sum(${WEIGHT}) FILTER (WHERE r.kind IN ('FORENOON', 'AFTERNOON')), 0) AS session_credit,
             count(*) FILTER (WHERE r.kind = 'DAY' AND r.status <> 'EXCUSED')
               + 0.5 * count(*) FILTER (WHERE r.kind IN ('FORENOON', 'AFTERNOON') AND r.status <> 'EXCUSED') AS session_countable,
             coalesce(sum(${WEIGHT}) FILTER (WHERE r.kind = 'PERIOD'), 0) AS periods_attended,
             count(*) FILTER (WHERE r.kind = 'PERIOD' AND r.status <> 'EXCUSED') AS periods_countable
      FROM attendance_records r
      WHERE ${recordsIn(tenantId, academicYearId, from, to)} AND ${IN_MIXED_DAY}
      GROUP BY r.student_id, r.section_id, r.date
    ) m
  )`;

/* One row per student and day over the registers taken: dayParts, then student_days */
const studentDays = (tenantId, academicYearId, from, to) => sql`
  ${dayParts(tenantId, academicYearId, from, to)}, student_days AS (
    SELECT student_id, section_id, date, 0 AS periods_attended, 0 AS periods_countable, credit, countable FROM plain
    UNION ALL
    SELECT student_id, section_id, date, periods_attended, periods_countable, credit, countable FROM mixed_days
  )`;

export const analyticsQueries = {
  headcounts: async (tenantId, academicYearId) => {
    const row = await first(sql`
      SELECT
        (SELECT count(*) FROM student_enrollments WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND status = 'ACTIVE' AND is_active) AS students,
        (SELECT count(*) FROM teachers WHERE tenant_id = ${tenantId} AND is_active) AS teachers,
        (SELECT count(*) FROM staff_members WHERE tenant_id = ${tenantId} AND is_active) AS staff,
        (SELECT count(*) FROM sections WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND is_active) AS sections,
        (SELECT count(*) FROM classes WHERE tenant_id = ${tenantId} AND is_active) AS classes,
        (SELECT count(*) FROM students WHERE tenant_id = ${tenantId} AND is_active AND created_at >= now() - interval '30 days') AS "admissionsLast30Days"`);
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, num(v)]));
  },

  /* absent: students with no attendance that day; partlyAbsent: some of it (a session, too few periods…) */
  attendanceOn: async (tenantId, academicYearId, date) => {
    const row = await first(sql`
      ${studentDays(tenantId, academicYearId, date, date)}
      SELECT
        (SELECT count(DISTINCT section_id) FROM attendance_sessions WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND date = ${date} AND is_active) AS "sectionsTaken",
        (SELECT count(*) FROM sections WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND is_active) AS "sectionsTotal",
        sum(credit) AS attended, sum(countable) AS countable,
        count(*) FILTER (WHERE countable > 0 AND credit = 0) AS absent,
        count(*) FILTER (WHERE credit > 0 AND credit < countable) AS "partlyAbsent"
      FROM student_days`);
    return {
      date,
      sectionsTaken: num(row.sectionsTaken),
      sectionsTotal: num(row.sectionsTotal),
      absent: num(row.absent),
      partlyAbsent: num(row.partlyAbsent),
      presentPercentage: percent(row.attended, row.countable)
    };
  },

  /* received*: receipts (gross); refunded*: money paid back (processed, or pending at the
     gateway); the month is [monthStart, monthStart + 1 month) at the school */
  feeSummary: async (tenantId, academicYearId, { today, monthStart, timezone }) => {
    const row = await first(sql`
      SELECT
        (SELECT coalesce(sum(amount), 0) FROM payments
          WHERE tenant_id = ${tenantId} AND status = 'SUCCEEDED' AND is_active
            AND ${inLocalMonth(PAID_AT, monthStart, timezone)}) AS "receivedThisMonth",
        (SELECT coalesce(sum(amount), 0) FROM payment_refunds
          WHERE tenant_id = ${tenantId} AND status IN ('PROCESSED', 'PENDING') AND is_active
            AND ${inLocalMonth(REFUNDED_AT, monthStart, timezone)}) AS "refundedThisMonth",
        (SELECT coalesce(sum(p.amount), 0) FROM payments p JOIN invoices i ON i.id = p.invoice_id
          WHERE p.tenant_id = ${tenantId} AND p.status = 'SUCCEEDED' AND p.is_active AND i.academic_year_id = ${academicYearId}) AS "receivedThisYear",
        (SELECT coalesce(sum(r.amount), 0) FROM payment_refunds r LEFT JOIN invoices i ON i.id = r.invoice_id
          WHERE r.tenant_id = ${tenantId} AND r.status IN ('PROCESSED', 'PENDING') AND r.is_active
            AND (i.academic_year_id = ${academicYearId}
              /* Credit paid back (no invoice): by when it was paid */
              OR (r.invoice_id IS NULL AND EXISTS (SELECT 1 FROM academic_years y WHERE y.id = ${academicYearId}
                AND ${onLocalDays(sql.raw("r.processed_at"), sql.raw("y.start_date"), sql.raw("y.end_date"), timezone)})))) AS "refundedThisYear",
        coalesce(sum(balance) FILTER (WHERE status IN ('ISSUED', 'PARTIALLY_PAID')), 0) AS outstanding,
        coalesce(sum(balance) FILTER (WHERE status IN ('ISSUED', 'PARTIALLY_PAID') AND due_date < ${today}::date), 0) AS overdue,
        count(*) FILTER (WHERE status IN ('ISSUED', 'PARTIALLY_PAID') AND due_date < ${today}::date) AS "overdueInvoices",
        coalesce(sum(total) FILTER (WHERE status <> 'CANCELLED' AND kind NOT IN ('ARREARS', 'OPENING_BALANCE')), 0) AS billed,
        /* Dues brought in from an earlier year or the old system (AUD-031/032): owed, not billed this year */
        coalesce(sum(total) FILTER (WHERE status <> 'CANCELLED' AND kind IN ('ARREARS', 'OPENING_BALANCE')), 0) AS "broughtForward",
        /* This year's dues moved into a later year */
        coalesce(sum(balance) FILTER (WHERE status = 'CARRIED_FORWARD'), 0) AS "carriedForward",
        coalesce(sum(discount) FILTER (WHERE status <> 'CANCELLED'), 0) AS concessions,
        coalesce(sum(late_fee) FILTER (WHERE status <> 'CANCELLED'), 0) AS "lateFees",
        coalesce(sum(late_fee_waived_amount) FILTER (WHERE status <> 'CANCELLED'), 0) AS "lateFeesWaived",
        (SELECT coalesce(sum(balance), 0) FROM student_credit_balances
          WHERE tenant_id = ${tenantId} AND is_active) AS "creditHeld"
      FROM invoices WHERE tenant_id = ${tenantId} AND academic_year_id = ${academicYearId} AND is_active`);
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, num(v)]));
  },

  upcomingPapers: async (tenantId, today, days) =>
    num(
      (
        await first(sql`
          SELECT count(*) AS n FROM exam_papers
          WHERE tenant_id = ${tenantId} AND is_active AND exam_date BETWEEN ${today}::date AND ${today}::date + ${days}::int`)
      ).n
    ),

  /* The attendance dashboard over [from, to] in one query, reading the year's marks once
     per total instead of once per list (the three lists used to hold three of the school's
     connections for the whole request: docs/PERFORMANCE.md):
     - bySection: attendance % per section (of registers taken, in days), plus the period
       percentage of period-wise registers;
     - trend: per day, the % and the students absent the whole day;
     - low: students under `threshold` % with at least `minDays` countable days.
     Totals are taken from the plain marks directly and from the mixed days' rows. */
  attendanceReport: async (tenantId, academicYearId, from, to, { threshold, minDays }) => {
    const [row] = await queryRows(sql`
      ${dayParts(tenantId, academicYearId, from, to)}, section_days AS (
        SELECT section_id, date, sum(credit) AS attended, sum(countable) AS countable,
               count(*) FILTER (WHERE countable > 0 AND credit = 0) AS absent,
               0 AS periods_attended, 0 AS periods_countable
        FROM plain GROUP BY section_id, date
        UNION ALL
        SELECT section_id, date, sum(credit), sum(countable), count(*) FILTER (WHERE countable > 0 AND credit = 0),
               sum(periods_attended), sum(periods_countable)
        FROM mixed_days GROUP BY section_id, date
      ), student_totals AS (
        SELECT section_id, student_id, sum(attended) AS attended, sum(countable) AS countable FROM (
          SELECT section_id, student_id, sum(credit) AS attended, sum(countable) AS countable
          FROM plain GROUP BY section_id, student_id
          UNION ALL
          SELECT section_id, student_id, sum(credit), sum(countable)
          FROM mixed_days GROUP BY section_id, student_id
        ) t GROUP BY section_id, student_id
      )
      SELECT
        (SELECT coalesce(json_agg(x ORDER BY x.class_order, x.section_name), '[]') FROM (
           SELECT s.id AS "sectionId", c.class_name || '-' || s.section_name AS section, c.class_order, s.section_name,
                  sum(d.attended) AS attended, sum(d.countable) AS countable, count(d.date) AS days,
                  sum(d.periods_attended) AS "periodsAttended", sum(d.periods_countable) AS "periodsCountable"
           FROM sections s
           JOIN classes c ON c.id = s.class_id
           LEFT JOIN section_days d ON d.section_id = s.id
           WHERE s.tenant_id = ${tenantId} AND s.academic_year_id = ${academicYearId} AND s.is_active
           GROUP BY s.id, c.class_name, c.class_order, s.section_name) x) AS "bySection",
        (SELECT coalesce(json_agg(x ORDER BY x.date), '[]') FROM (
           SELECT date::text AS date, sum(attended) AS attended, sum(countable) AS countable, sum(absent) AS absent
           FROM section_days GROUP BY date) x) AS trend,
        (SELECT coalesce(json_agg(x), '[]') FROM (
           SELECT t.student_id AS "studentId", u.first_name AS "firstName", u.last_name AS "lastName",
                  c.class_name || '-' || s.section_name AS section,
                  sum(t.attended) AS attended, sum(t.countable) AS countable
           FROM student_totals t
           JOIN students st ON st.id = t.student_id
           JOIN users u ON u.id = st.user_id
           JOIN sections s ON s.id = t.section_id
           JOIN classes c ON c.id = s.class_id
           GROUP BY t.student_id, u.first_name, u.last_name, c.class_name, s.section_name
           HAVING sum(t.countable) >= ${minDays}) x) AS low`);
    return {
      bySection: row.bySection.map(r => ({
        sectionId: r.sectionId,
        section: r.section,
        daysRecorded: num(r.days),
        percentage: percent(r.attended, r.countable),
        periodPercentage: percent(r.periodsAttended, r.periodsCountable)
      })),
      trend: row.trend.map(r => ({
        date: r.date,
        absent: num(r.absent),
        percentage: percent(r.attended, r.countable)
      })),
      lowAttendance: row.low
        .map(r => ({
          studentId: r.studentId,
          firstName: r.firstName,
          lastName: r.lastName,
          section: r.section,
          percentage: percent(r.attended, r.countable)
        }))
        .filter(r => r.percentage !== null && r.percentage < threshold)
        .sort((a, b) => a.percentage - b.percentage)
    };
  },

  /* Per month: receipts (gross) and money paid back that month; net = received - refunded.
     amount is received (kept for older clients). */
  collectionsByMonth: async (tenantId, from, to, timezone) =>
    (
      await queryRows(sql`
        WITH received AS (
          SELECT to_char(paid_at AT TIME ZONE ${timezone}, 'YYYY-MM') AS month, sum(amount) AS amount, count(*) AS payments
          FROM payments
          WHERE tenant_id = ${tenantId} AND status = 'SUCCEEDED' AND is_active
            AND ${onLocalDays(PAID_AT, from, to, timezone)}
          GROUP BY 1
        ), refunded AS (
          SELECT to_char(${REFUNDED_AT} AT TIME ZONE ${timezone}, 'YYYY-MM') AS month, sum(amount) AS amount
          FROM payment_refunds
          WHERE tenant_id = ${tenantId} AND status IN ('PROCESSED', 'PENDING') AND is_active
            AND ${onLocalDays(REFUNDED_AT, from, to, timezone)}
          GROUP BY 1
        )
        SELECT coalesce(received.month, refunded.month) AS month, received.amount AS received,
               received.payments, refunded.amount AS refunded
        FROM received FULL JOIN refunded ON refunded.month = received.month
        ORDER BY 1`)
    ).map(r => ({
      month: r.month,
      amount: num(r.received),
      received: num(r.received),
      refunded: num(r.refunded),
      net: Math.round((num(r.received) - num(r.refunded)) * 100) / 100,
      payments: num(r.payments)
    })),

  collectionsByMethod: async (tenantId, from, to, timezone) =>
    (
      await queryRows(sql`
        SELECT method, sum(amount) AS amount, count(*) AS payments
        FROM payments
        WHERE tenant_id = ${tenantId} AND status = 'SUCCEEDED' AND is_active
          AND ${onLocalDays(PAID_AT, from, to, timezone)}
        GROUP BY method ORDER BY amount DESC`)
    ).map(r => ({ method: r.method, amount: num(r.amount), payments: num(r.payments) })),

  /* Billed vs collected per class for a year. collected is what the invoices hold as paid,
     so net of refunds (netCollected; collected kept for older clients) */
  feesByClass: async (tenantId, academicYearId) =>
    (
      await queryRows(sql`
        SELECT c.id AS "classId", c.class_name AS "className",
               coalesce(sum(i.total) FILTER (WHERE i.kind NOT IN ('ARREARS', 'OPENING_BALANCE')), 0) AS billed,
               coalesce(sum(i.total) FILTER (WHERE i.kind IN ('ARREARS', 'OPENING_BALANCE')), 0) AS "broughtForward",
               sum(i.discount) AS concessions, sum(i.amount_paid) AS collected,
               coalesce(sum(i.balance) FILTER (WHERE i.status IN ('ISSUED', 'PARTIALLY_PAID')), 0) AS outstanding
        FROM invoices i
        JOIN student_enrollments e ON e.student_id = i.student_id AND e.academic_year_id = i.academic_year_id AND e.is_active
        JOIN sections s ON s.id = e.section_id
        JOIN classes c ON c.id = s.class_id
        WHERE i.tenant_id = ${tenantId} AND i.academic_year_id = ${academicYearId} AND i.is_active AND i.status <> 'CANCELLED'
        GROUP BY c.id, c.class_name, c.class_order ORDER BY c.class_order`)
    ).map(r => ({
      classId: r.classId,
      className: r.className,
      billed: num(r.billed),
      broughtForward: num(r.broughtForward),
      concessions: num(r.concessions),
      collected: num(r.collected),
      netCollected: num(r.collected),
      outstanding: num(r.outstanding)
    })),

  /* Concessions given on a year's live invoices, by why they were given */
  concessionsByCategory: async (tenantId, academicYearId) =>
    (
      await queryRows(sql`
        SELECT c.category, sum(ilc.amount) AS amount, count(DISTINCT i.student_id) AS students
        FROM invoice_line_concessions ilc
        JOIN invoices i ON i.id = ilc.invoice_id
        JOIN concessions c ON c.id = ilc.concession_id
        WHERE ilc.tenant_id = ${tenantId} AND ilc.is_active AND i.is_active
          AND i.academic_year_id = ${academicYearId} AND i.status <> 'CANCELLED'
        GROUP BY c.category ORDER BY amount DESC`)
    ).map(r => ({ category: r.category, amount: num(r.amount), students: num(r.students) })),

  /* Students with overdue balances, largest first */
  defaulters: async (tenantId, academicYearId, today, { limit }) =>
    (
      await queryRows(sql`
        SELECT i.student_id AS "studentId", st.admission_number AS "admissionNumber", u.first_name AS "firstName", u.last_name AS "lastName",
               c.class_name || '-' || s.section_name AS section,
               sum(i.balance) AS overdue, count(*) AS invoices, min(i.due_date)::text AS "oldestDueDate"
        FROM invoices i
        JOIN students st ON st.id = i.student_id
        JOIN users u ON u.id = st.user_id
        LEFT JOIN student_enrollments e ON e.student_id = i.student_id AND e.academic_year_id = i.academic_year_id AND e.is_active
        LEFT JOIN sections s ON s.id = e.section_id
        LEFT JOIN classes c ON c.id = s.class_id
        WHERE i.tenant_id = ${tenantId} AND i.academic_year_id = ${academicYearId} AND i.is_active
          AND i.status IN ('ISSUED', 'PARTIALLY_PAID') AND i.due_date < ${today}::date
        GROUP BY i.student_id, st.admission_number, u.first_name, u.last_name, c.class_name, s.section_name
        ORDER BY overdue DESC LIMIT ${limit}`)
    ).map(r => ({ ...r, overdue: num(r.overdue), invoices: num(r.invoices) }))
};
