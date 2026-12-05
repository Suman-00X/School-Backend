import { eq, gte, inArray, lte } from "drizzle-orm";
import { forbidden, notFound, unprocessable } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays, maxDate, minDate } from "../../../../common/utils/date.util.js";
import { studentService } from "../../../users/students/index.js";
import { enrollmentService } from "../../enrollments/index.js";
import { sectionService } from "../../sections/index.js";
import { OUTSIDE_SCOPE, teachingScope } from "../../teacher-assignments/index.js";
import { REMARK_KINDS, REMARK_SEVERITIES, WATCH_DAYS, WATCH_LIMIT } from "../constants/behaviourRemark.constants.js";
import { behaviourRemarks } from "../models/behaviourRemark.schema.js";
import { behaviourRemarkRepository } from "../repositories/behaviourRemark.repository.js";
import { behaviourRemarkService } from "./behaviourRemark.service.js";
import { fullName } from "../../../../common/utils/format.util.js";

const nameOf = student => fullName(student?.user);
const sectionNameOf = section => (section ? `${section.class?.className ?? ""}-${section.sectionName}` : null);

/* from..to inside the year (the whole year by default) */
const rangeIn = ({ from, to }, year) => {
  const range = {
    from: maxDate(from ?? year.startDate, year.startDate),
    to: minDate(to ?? year.endDate, year.endDate)
  };
  if (range.from > range.to)
    throw unprocessable(`from and to must overlap ${year.yearName} (${year.startDate} to ${year.endDate})`);
  return range;
};

/* "2026-06", "2026-07"… from the month of `from` to the month of `to` */
const monthsBetween = (from, to) => {
  const months = [];
  let [year, month] = from.slice(0, 7).split("-").map(Number);
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    months.push(key);
    if (key >= last) return months;
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
};

const zeroCounts = () => Object.fromEntries(REMARK_KINDS.map(kind => [kind, 0]));

/* Rows per month and kind -> one point per month: counts per kind and the points */
const monthlySeries = (rows, range) => {
  const series = new Map(
    monthsBetween(range.from, range.to).map(month => [
      month,
      { month, counts: zeroCounts(), total: 0, earned: 0, lost: 0 }
    ])
  );
  for (const row of rows) {
    const point = series.get(row.month);
    if (!point) continue;
    point.counts[row.kind] = row.count;
    point.total += row.count;
    point.earned += row.earned;
    point.lost += row.lost;
  }
  return [...series.values()].map(p => ({ ...p, net: p.earned - p.lost }));
};

const severityCounts = rows => {
  const counts = Object.fromEntries(REMARK_SEVERITIES.map(s => [s, 0]));
  for (const row of rows) counts[row.severity] = row.count;
  return counts;
};

const totalsOf = monthly => {
  const counts = zeroCounts();
  let earned = 0;
  let lost = 0;
  for (const point of monthly) {
    for (const kind of REMARK_KINDS) counts[kind] += point.counts[kind];
    earned += point.earned;
    lost += point.lost;
  }
  return {
    counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    points: { net: earned - lost, earned, lost }
  };
};

/* What the trends cover: one student, one section, one class's sections, or the school */
const scopeOf = ({ studentId, sectionId, classId }, sections) => {
  if (studentId) return { scope: "STUDENT", condition: eq(behaviourRemarks.studentId, studentId) };
  if (sectionId) {
    if (!sections.some(s => s.id === sectionId)) throw notFound("Section");
    return { scope: "SECTION", condition: eq(behaviourRemarks.sectionId, sectionId) };
  }
  if (classId) {
    const ids = sections.filter(s => s.classId === classId).map(s => s.id);
    if (!ids.length) throw notFound("Class");
    return { scope: "CLASS", condition: inArray(behaviourRemarks.sectionId, ids) };
  }
  return { scope: "SCHOOL", condition: null };
};

/* The breakdowns of one set of remarks, all aggregated in SQL */
const breakdowns = async (ctx, conditions, range) => {
  const inRange = [
    ...conditions,
    gte(behaviourRemarks.occurredOn, range.from),
    lte(behaviourRemarks.occurredOn, range.to)
  ];
  const [monthly, byCategory, bySeverity] = await Promise.all([
    behaviourRemarkRepository.monthly(ctx.tenantId, inRange),
    behaviourRemarkRepository.byCategory(ctx.tenantId, inRange),
    behaviourRemarkRepository.bySeverity(ctx.tenantId, inRange)
  ]);
  const series = monthlySeries(monthly, range);
  return {
    ...range,
    totals: totalsOf(series),
    monthly: series,
    byCategory: byCategory.map(c => ({ ...c, net: c.earned - c.lost })),
    bySeverity: severityCounts(bySeverity)
  };
};

/* Concerns and incidents in the WATCH_DAYS days up to `to` (or today), against the WATCH_DAYS
   before: rising first */
const studentsToWatch = async (ctx, conditions, range, sections) => {
  const end = minDate(range.to, await tenantToday(ctx.tenantId));
  const recentFrom = addDays(end, -WATCH_DAYS);
  const rows = await behaviourRemarkRepository.watchList(ctx.tenantId, conditions, {
    previousFrom: addDays(recentFrom, -WATCH_DAYS),
    recentFrom,
    to: end,
    limit: WATCH_LIMIT
  });
  const students = new Map(
    (
      await studentService.findManyByIds(
        ctx,
        rows.map(r => r.studentId)
      )
    ).map(s => [s.id, s])
  );
  const sectionsById = new Map(sections.map(s => [s.id, s]));
  return {
    from: addDays(recentFrom, 1),
    to: end,
    days: WATCH_DAYS,
    students: rows.map(r => {
      const student = students.get(r.studentId);
      return {
        studentId: r.studentId,
        name: nameOf(student),
        admissionNumber: student?.admissionNumber ?? null,
        sectionId: r.sectionId,
        sectionName: sectionNameOf(sectionsById.get(r.sectionId)),
        recent: r.recent,
        previous: r.previous,
        change: r.recent - r.previous,
        lastOn: r.lastOn
      };
    })
  };
};

/* Standard competition ranking: equal net points share a rank */
const ranked = rows => {
  let rank = 0;
  return rows.map((row, index) => {
    if (index === 0 || row.net !== rows[index - 1].net) rank = index + 1;
    return { ...row, rank };
  });
};

export const behaviourTrendsService = {
  /* Staff: the year (or from..to inside it) for the school, a class, a section or a student,
     counting only what the caller may read (teachers: their sections and their own remarks) */
  trends: async (ctx, query) => {
    const year = ctx.academicYear;
    const range = rangeIn(query, year);
    const sections = await sectionService.findAllInYear(ctx, year.id);
    const { scope, condition } = scopeOf(query, sections);
    const conditions = [
      eq(behaviourRemarks.academicYearId, year.id),
      condition,
      await behaviourRemarkService.visibility(ctx)
    ].filter(Boolean);
    const [result, watch] = await Promise.all([
      breakdowns(ctx, conditions, range),
      scope === "STUDENT" ? null : studentsToWatch(ctx, conditions, range, sections)
    ]);
    return { scope, ...result, studentsToWatch: watch };
  },

  /* Net points per student of a section, or of a class's sections, for the year. Teachers:
     sections they teach, counting what they may read. */
  leaderboard: async (ctx, { sectionId, classId }) => {
    const year = ctx.academicYear;
    const all = await sectionService.findAllInYear(ctx, year.id);
    let sections = sectionId ? all.filter(s => s.id === sectionId) : all.filter(s => s.classId === classId);
    if (!sections.length) throw notFound(sectionId ? "Section" : "Class");
    if (sectionId) await teachingScope.assertSection(ctx, sectionId);
    else {
      const allowed = await teachingScope.sectionIds(ctx);
      if (allowed) sections = sections.filter(s => allowed.includes(s.id));
      if (!sections.length) throw forbidden(OUTSIDE_SCOPE);
    }
    const rosters = await Promise.all(sections.map(s => enrollmentService.findRoster(ctx, s.id)));
    const roster = rosters.flatMap((rows, i) => rows.map(e => ({ ...e, section: sections[i] })));
    const studentIds = roster.map(e => e.studentId);
    const totals = studentIds.length
      ? await behaviourRemarkRepository.perStudent(
          ctx.tenantId,
          [
            eq(behaviourRemarks.academicYearId, year.id),
            inArray(behaviourRemarks.studentId, studentIds),
            await behaviourRemarkService.visibility(ctx)
          ].filter(Boolean)
        )
      : [];
    const byStudent = new Map(totals.map(t => [t.studentId, t]));
    const rows = roster
      .map(e => {
        const t = byStudent.get(e.studentId);
        const earned = t?.earned ?? 0;
        const lost = t?.lost ?? 0;
        return {
          studentId: e.studentId,
          name: nameOf(e.student),
          admissionNumber: e.student?.admissionNumber ?? null,
          rollNumber: e.rollNumber ?? null,
          sectionId: e.section.id,
          sectionName: sectionNameOf(e.section),
          net: earned - lost,
          earned,
          lost,
          appreciations: t?.appreciations ?? 0,
          concerns: t?.concerns ?? 0,
          incidents: t?.incidents ?? 0
        };
      })
      .sort((a, b) => b.net - a.net || b.earned - a.earned || a.name.localeCompare(b.name));
    return { scope: sectionId ? "SECTION" : "CLASS", sectionIds: sections.map(s => s.id), students: ranked(rows) };
  },

  /* Portal: one child's year, never staff-only entries (the caller checks the child is theirs) */
  forStudent: async (ctx, studentId, query) => {
    const range = rangeIn(query, ctx.academicYear);
    const result = await breakdowns(
      ctx,
      [
        eq(behaviourRemarks.academicYearId, ctx.academicYearId),
        eq(behaviourRemarks.studentId, studentId),
        eq(behaviourRemarks.staffOnly, false)
      ],
      range
    );
    return { scope: "STUDENT", ...result };
  }
};
