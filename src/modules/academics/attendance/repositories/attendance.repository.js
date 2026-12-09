import { asc, between, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { ATTENDANCE_WEIGHT } from "../../shared/constants/academic.constants.js";
import { subjects } from "../../subjects/models/subject.schema.js";
import { attendanceRecords, attendanceSessions } from "../models/attendance.schema.js";
import { attendanceFreePeriods } from "../models/attendanceFreePeriod.schema.js";
import { attendanceModeRules } from "../models/attendanceModeRule.schema.js";
import { attendancePolicies } from "../models/attendancePolicy.schema.js";
import { excluded } from "../../../../common/database/sql.js";

/* A mark's weight (D-07), from the constants: CASE r.status WHEN 'PRESENT' THEN 1 … */
const WEIGHT = sql.raw(
  `CASE r.status ${Object.entries(ATTENDANCE_WEIGHT)
    .map(([status, weight]) => `WHEN '${status}' THEN ${Number(weight)}`)
    .join(" ")} ELSE 0 END`
);

export const attendanceSessionRepository = {
  ...createRepository({ table: attendanceSessions, queryKey: "attendanceSessions" }),

  /* Create or refresh the register for (section, date, kind, period). -> { id, created, updatedAt } */
  upsert: async (tenantId, values, { dbc = db } = {}) => {
    const [row] = await dbc
      .insert(attendanceSessions)
      .values({ ...values, tenantId, isActive: true })
      .onConflictDoUpdate({
        target: [
          attendanceSessions.sectionId,
          attendanceSessions.date,
          attendanceSessions.kind,
          attendanceSessions.periodNumber
        ],
        set: {
          subjectId: excluded(attendanceSessions.subjectId),
          takenBy: excluded(attendanceSessions.takenBy),
          isSubstitute: excluded(attendanceSessions.isSubstitute),
          takenAt: new Date(),
          remarks: excluded(attendanceSessions.remarks),
          lockOverrideReason: excluded(attendanceSessions.lockOverrideReason),
          lockOverriddenBy: excluded(attendanceSessions.lockOverriddenBy),
          lockOverriddenAt: excluded(attendanceSessions.lockOverriddenAt),
          isActive: true,
          updatedAt: new Date()
        }
      })
      .returning({
        id: attendanceSessions.id,
        created: sql`(xmax = 0)`.mapWith(Boolean),
        updatedAt: attendanceSessions.updatedAt
      });
    return row;
  },

  /* Lock the register of (section, date, kind, period) for the rest of the transaction
     (removing a mark vs retaking the register) -> the register, or null */
  lockAt: async (tenantId, { sectionId, date, kind, periodNumber }, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(attendanceSessions)
      .where(
        scoped(
          attendanceSessions,
          tenantId,
          eq(attendanceSessions.sectionId, sectionId),
          eq(attendanceSessions.date, date),
          eq(attendanceSessions.kind, kind),
          eq(attendanceSessions.periodNumber, periodNumber)
        )
      )
      .for("update");
    return row ?? null;
  },

  /* Was the register of one period taken? */
  periodTaken: (tenantId, { sectionId, date, periodNumber }, { dbc = db } = {}) =>
    attendanceSessionRepository.exists(
      tenantId,
      [
        eq(attendanceSessions.sectionId, sectionId),
        eq(attendanceSessions.date, date),
        eq(attendanceSessions.kind, "PERIOD"),
        eq(attendanceSessions.periodNumber, periodNumber)
      ],
      { dbc }
    ),

  /* Registers of some sections in [from, to], with the period's subject */
  findInRange: (tenantId, { sectionIds, from, to }) =>
    sectionIds.length
      ? db
          .select({
            id: attendanceSessions.id,
            sectionId: attendanceSessions.sectionId,
            date: attendanceSessions.date,
            kind: attendanceSessions.kind,
            periodNumber: attendanceSessions.periodNumber,
            subjectId: attendanceSessions.subjectId,
            subjectName: subjects.subjectName,
            takenBy: attendanceSessions.takenBy,
            isSubstitute: attendanceSessions.isSubstitute,
            takenAt: attendanceSessions.takenAt,
            updatedAt: attendanceSessions.updatedAt,
            lockOverrideReason: attendanceSessions.lockOverrideReason,
            lockOverriddenBy: attendanceSessions.lockOverriddenBy,
            lockOverriddenAt: attendanceSessions.lockOverriddenAt
          })
          .from(attendanceSessions)
          .leftJoin(subjects, eq(subjects.id, attendanceSessions.subjectId))
          .where(
            scoped(
              attendanceSessions,
              tenantId,
              inArray(attendanceSessions.sectionId, sectionIds),
              between(attendanceSessions.date, from, to)
            )
          )
          .orderBy(asc(attendanceSessions.date), asc(attendanceSessions.kind), asc(attendanceSessions.periodNumber))
      : []
};

export const attendanceRecordRepository = {
  ...createRepository({ table: attendanceRecords, queryKey: "attendanceRecords" }),

  upsertMany: (tenantId, rows, { dbc = db } = {}) =>
    dbc
      .insert(attendanceRecords)
      .values(rows.map(row => ({ ...row, tenantId, isActive: true })))
      .onConflictDoUpdate({
        target: [attendanceRecords.sessionId, attendanceRecords.studentId],
        set: {
          status: excluded(attendanceRecords.status),
          remarks: excluded(attendanceRecords.remarks),
          isActive: true,
          updatedAt: new Date()
        }
      }),

  /* A student's mark in a register, or null */
  findMark: (tenantId, { sessionId, studentId }, { dbc = db } = {}) =>
    attendanceRecordRepository.findOne(
      tenantId,
      [eq(attendanceRecords.sessionId, sessionId), eq(attendanceRecords.studentId, studentId)],
      { dbc }
    ),

  /* How many marks a register still has */
  countInSession: (tenantId, sessionId, { dbc = db } = {}) =>
    attendanceRecordRepository.count(tenantId, [eq(attendanceRecords.sessionId, sessionId)], { dbc }),

  /* Marks of a section and/or a student in [from, to] (every kind) */
  findInRange: (tenantId, { sectionId, studentId, academicYearId, from, to }) =>
    db
      .select({
        studentId: attendanceRecords.studentId,
        sectionId: attendanceRecords.sectionId,
        date: attendanceRecords.date,
        kind: attendanceRecords.kind,
        periodNumber: attendanceRecords.periodNumber,
        status: attendanceRecords.status,
        remarks: attendanceRecords.remarks
      })
      .from(attendanceRecords)
      .where(
        scoped(
          attendanceRecords,
          tenantId,
          sectionId ? eq(attendanceRecords.sectionId, sectionId) : undefined,
          studentId ? eq(attendanceRecords.studentId, studentId) : undefined,
          academicYearId ? eq(attendanceRecords.academicYearId, academicYearId) : undefined,
          between(attendanceRecords.date, from, to)
        )
      )
      .orderBy(asc(attendanceRecords.date), asc(attendanceRecords.periodNumber)),

  /* Per section and student, the totals of their marked days among `days` (AUD-020): the
     same day rules as attendanceCalculation.dayOf, worked out in PostgreSQL so a school-wide
     page reads one row per student instead of every mark of the year.
     A day counts when the student has a mark in one of the section's registers that day; its
     kind is the section's registers': periods if any period register was taken, else
     forenoon/afternoon if one was, else the day register.
     -> [{ sectionId, studentId, marked, credit, countable, present, absent, late, halfDay,
           excused, periodDays, periodsHeld, periodsAttended, periodsExcused }] */
  totalsBySectionStudent: async (tenantId, { sectionIds, days, threshold }) => {
    if (!sectionIds.length || !days.length) return [];
    const sectionList = sql.join(
      sectionIds.map(id => sql`${id}`),
      sql`, `
    );
    const dayList = sql`${`{${days.join(",")}}`}::date[]`;
    const { rows } = await db.execute(sql`
      WITH entries AS (
        /* The section's registers (no student) and the students' marks, in one stream: each
           day's registers reach its marks through a window, not a join, so the plan stays a
           scan and a sort whatever the planner estimates */
        SELECT section_id, date, NULL::uuid AS student_id, kind, NULL::attendance_status AS status
        FROM attendance_sessions
        WHERE tenant_id = ${tenantId} AND is_active AND section_id IN (${sectionList})
          AND date BETWEEN ${days[0]} AND ${days.at(-1)} AND date = ANY(${dayList})
        UNION ALL
        SELECT r.section_id, r.date, r.student_id, r.kind, r.status
        FROM attendance_records r
        WHERE r.tenant_id = ${tenantId} AND r.is_active AND r.section_id IN (${sectionList})
          AND r.date BETWEEN ${days[0]} AND ${days.at(-1)} AND r.date = ANY(${dayList})
      ), dated AS (
        SELECT e.*,
               count(*) FILTER (WHERE e.student_id IS NULL AND e.kind = 'PERIOD') OVER day AS day_periods,
               coalesce(bool_or(e.kind IN ('FORENOON', 'AFTERNOON')) FILTER (WHERE e.student_id IS NULL) OVER day, false)
                 AS day_sessions
        FROM entries e
        WINDOW day AS (PARTITION BY e.section_id, e.date)
      ), marks AS (
        SELECT r.section_id, r.student_id, r.date,
               max(r.day_periods)::int AS periods,
               bool_or(r.day_sessions) AS sessions,
               coalesce(sum(${WEIGHT}) FILTER (WHERE r.kind = 'PERIOD'), 0) AS p_attended,
               count(*) FILTER (WHERE r.kind = 'PERIOD' AND r.status = 'EXCUSED')::int AS p_excused,
               coalesce(sum(${WEIGHT} / 2.0) FILTER (WHERE r.kind IN ('FORENOON', 'AFTERNOON')), 0) AS s_credit,
               count(*) FILTER (WHERE r.kind IN ('FORENOON', 'AFTERNOON') AND r.status = 'EXCUSED')::int AS s_excused,
               coalesce(bool_or(r.status = 'LATE') FILTER (WHERE r.kind IN ('FORENOON', 'AFTERNOON')), false) AS s_late,
               max(r.status::text) FILTER (WHERE r.kind = 'DAY') AS d_status,
               max(${WEIGHT}) FILTER (WHERE r.kind = 'DAY') AS d_weight
        FROM dated r
        WHERE r.student_id IS NOT NULL
        GROUP BY r.section_id, r.student_id, r.date
      ), judged AS (
        SELECT m.section_id, m.student_id, m.periods, m.p_attended, m.p_excused,
               CASE
                 WHEN m.periods > 0 THEN
                   CASE WHEN m.periods - m.p_excused = 0 THEN 'EXCUSED'
                        WHEN m.p_attended * 100 >= ${threshold} * (m.periods - m.p_excused) THEN 'PRESENT'
                        ELSE 'ABSENT' END
                 WHEN m.sessions THEN
                   CASE WHEN 1 - 0.5 * m.s_excused = 0 THEN 'EXCUSED'
                        WHEN m.s_credit = 0 THEN 'ABSENT'
                        WHEN m.s_credit = 1 - 0.5 * m.s_excused THEN CASE WHEN m.s_late THEN 'LATE' ELSE 'PRESENT' END
                        ELSE 'HALF_DAY' END
                 ELSE m.d_status
               END AS status,
               CASE
                 WHEN m.periods > 0 THEN
                   CASE WHEN m.periods - m.p_excused > 0
                         AND m.p_attended * 100 >= ${threshold} * (m.periods - m.p_excused) THEN 1 ELSE 0 END
                 WHEN m.sessions THEN m.s_credit
                 ELSE coalesce(m.d_weight, 0)
               END AS credit,
               CASE
                 WHEN m.periods > 0 THEN CASE WHEN m.periods - m.p_excused = 0 THEN 0 ELSE 1 END
                 WHEN m.sessions THEN 1 - 0.5 * m.s_excused
                 ELSE CASE WHEN m.d_status = 'EXCUSED' THEN 0 ELSE 1 END
               END AS countable
        FROM marks m
      )
      SELECT section_id AS "sectionId", student_id AS "studentId",
             count(*)::int AS marked,
             sum(credit)::float AS credit,
             sum(countable)::float AS countable,
             count(*) FILTER (WHERE status = 'PRESENT')::int AS present,
             count(*) FILTER (WHERE status = 'ABSENT')::int AS absent,
             count(*) FILTER (WHERE status = 'LATE')::int AS late,
             count(*) FILTER (WHERE status = 'HALF_DAY')::int AS "halfDay",
             count(*) FILTER (WHERE status = 'EXCUSED')::int AS excused,
             count(*) FILTER (WHERE periods > 0)::int AS "periodDays",
             coalesce(sum(periods) FILTER (WHERE periods > 0), 0)::int AS "periodsHeld",
             coalesce(sum(p_attended) FILTER (WHERE periods > 0), 0)::float AS "periodsAttended",
             coalesce(sum(p_excused) FILTER (WHERE periods > 0), 0)::int AS "periodsExcused"
      FROM judged
      GROUP BY section_id, student_id
    `);
    return rows;
  },

  /* A student's ABSENT marks on these dates, in registers of these kinds, become EXCUSED
     (an empty remark says why) -> the marks changed */
  excuseAbsences: (tenantId, { studentId, dates, kinds, remarks }, { dbc = db } = {}) =>
    dbc
      .update(attendanceRecords)
      .set({
        status: "EXCUSED",
        remarks: sql`coalesce(${attendanceRecords.remarks}, ${remarks})`,
        updatedAt: new Date()
      })
      .where(
        scoped(
          attendanceRecords,
          tenantId,
          eq(attendanceRecords.studentId, studentId),
          inArray(attendanceRecords.date, dates),
          inArray(attendanceRecords.kind, kinds),
          eq(attendanceRecords.status, "ABSENT")
        )
      )
      .returning({
        date: attendanceRecords.date,
        kind: attendanceRecords.kind,
        periodNumber: attendanceRecords.periodNumber
      })
};

export const attendancePolicyRepository = {
  ...createRepository({ table: attendancePolicies, queryKey: "attendancePolicies" }),

  /* The school's policy, created with defaults the first time (safe under concurrency).
     Read first: once it exists (always, after the first day) a read costs one query, not an
     insert and a read (O2, O3) */
  ensure: async tenantId => {
    const read = async () =>
      (await db.select().from(attendancePolicies).where(eq(attendancePolicies.tenantId, tenantId)))[0];
    const existing = await read();
    if (existing) return existing;
    await db
      .insert(attendancePolicies)
      .values({ tenantId })
      .onConflictDoNothing({ target: attendancePolicies.tenantId });
    return read();
  },

  /* Mode changes take it FOR UPDATE, and so do concurrent policy edits. A mode change
     starts tomorrow at the earliest, so only a register for today can meet one (made just
     before the school's midnight): that register takes it FOR SHARE. */
  lock: async (tenantId, policyId, { dbc, strength = "update" }) => {
    const [row] = await dbc
      .select()
      .from(attendancePolicies)
      .where(scoped(attendancePolicies, tenantId, eq(attendancePolicies.id, policyId)))
      .for(strength);
    return row ?? null;
  }
};

export const attendanceModeRuleRepository = {
  ...createRepository({
    table: attendanceModeRules,
    queryKey: "attendanceModeRules",
    orderBy: asc(attendanceModeRules.effectiveFrom)
  }),

  /* The school's rules starting on or after `from`: replaced or cancelled by a new rule from that date */
  retireFrom: (tenantId, { from }, { dbc }) =>
    dbc
      .update(attendanceModeRules)
      .set({ isActive: false })
      .where(scoped(attendanceModeRules, tenantId, gte(attendanceModeRules.effectiveFrom, from)))
};

export const attendanceFreePeriodRepository = {
  ...createRepository({
    table: attendanceFreePeriods,
    queryKey: "attendanceFreePeriods",
    orderBy: [asc(attendanceFreePeriods.date), asc(attendanceFreePeriods.periodNumber)]
  }),

  /* Mark (section, date, period) free, or revive a removed row / change its reason.
     -> { id, created } (created: no free period was in force) */
  upsert: async (tenantId, values, { dbc = db } = {}) => {
    const [row] = await dbc
      .insert(attendanceFreePeriods)
      .values({ ...values, tenantId, isActive: true })
      .onConflictDoUpdate({
        target: [attendanceFreePeriods.sectionId, attendanceFreePeriods.date, attendanceFreePeriods.periodNumber],
        set: {
          reason: excluded(attendanceFreePeriods.reason),
          markedBy: excluded(attendanceFreePeriods.markedBy),
          markedAt: new Date(),
          lockOverrideReason: excluded(attendanceFreePeriods.lockOverrideReason),
          lockOverriddenBy: excluded(attendanceFreePeriods.lockOverriddenBy),
          lockOverriddenAt: excluded(attendanceFreePeriods.lockOverriddenAt),
          isActive: true,
          updatedAt: new Date()
        }
      })
      .returning({ id: attendanceFreePeriods.id });
    return row;
  },

  /* List conditions: some sections (null = all) and a date range (either end optional) */
  filters: ({ sectionIds, from, to }) => [
    sectionIds ? inArray(attendanceFreePeriods.sectionId, sectionIds) : undefined,
    from ? gte(attendanceFreePeriods.date, from) : undefined,
    to ? lte(attendanceFreePeriods.date, to) : undefined
  ],

  /* The free period in force at (section, date, period), or null */
  findAt: (tenantId, { sectionId, date, periodNumber }, { dbc = db } = {}) =>
    attendanceFreePeriodRepository.findOne(
      tenantId,
      [
        eq(attendanceFreePeriods.sectionId, sectionId),
        eq(attendanceFreePeriods.date, date),
        eq(attendanceFreePeriods.periodNumber, periodNumber)
      ],
      { dbc }
    ),

  /* Free periods of some sections in [from, to] */
  findInRange: (tenantId, { sectionIds, from, to }, { dbc = db } = {}) =>
    sectionIds.length
      ? dbc
          .select()
          .from(attendanceFreePeriods)
          .where(
            scoped(
              attendanceFreePeriods,
              tenantId,
              inArray(attendanceFreePeriods.sectionId, sectionIds),
              between(attendanceFreePeriods.date, from, to)
            )
          )
          .orderBy(asc(attendanceFreePeriods.date), asc(attendanceFreePeriods.periodNumber))
      : []
};
