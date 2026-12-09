import { unprocessable } from "../../../../common/http/errors.js";
import { getTenant, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { minDate } from "../../../../common/utils/date.util.js";
import { attendanceModeService } from "../../../academics/attendance/index.js";
import { examService } from "../../../academics/exams/index.js";
import { reportCardService } from "../../../academics/report-cards/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { analyticsQueries as q } from "../repositories/analytics.queries.js";

const yearOf = ctx => {
  if (!ctx.academicYear) throw unprocessable("No academic year for this report");
  return ctx.academicYear;
};

/* [from, to] defaulting to academic-year start .. today, clamped to the year */
const rangeOf = async (ctx, { from, to }) => {
  const year = yearOf(ctx);
  const today = await tenantToday(ctx.tenantId);
  return {
    from: from ?? year.startDate,
    to: minDate(to ?? today, year.endDate),
    today
  };
};

const collectionRate = ({ billed, broughtForward = 0, outstanding, carriedForward = 0 }) => {
  const due = billed + broughtForward;
  return due ? Math.round(((due - outstanding - carriedForward) / due) * 1000) / 10 : null;
};

export const dashboardService = {
  /* One call for the admin home screen */
  overview: async ctx => {
    const year = yearOf(ctx);
    const tenant = await getTenant(ctx.tenantId);
    const today = await tenantToday(ctx.tenantId);
    const [headcounts, attendance, fees, upcomingPapers] = await Promise.all([
      q.headcounts(ctx.tenantId, year.id),
      q.attendanceOn(ctx.tenantId, year.id, today),
      q.feeSummary(ctx.tenantId, year.id, {
        today,
        monthStart: `${today.slice(0, 7)}-01`,
        timezone: tenant?.timezone ?? "UTC"
      }),
      q.upcomingPapers(ctx.tenantId, today, 14)
    ]);
    return {
      academicYear: { id: year.id, yearName: year.yearName },
      today,
      currency: tenant?.currency ?? "INR",
      headcounts,
      attendanceToday: attendance,
      fees: {
        ...fees,
        /* Gross receipts under their older names (both bounded like received*) */
        collectedThisMonth: fees.receivedThisMonth,
        collectedThisYear: fees.receivedThisYear,
        /* Receipts minus money paid back */
        netCollectedThisMonth: Math.round((fees.receivedThisMonth - fees.refundedThisMonth) * 100) / 100,
        netCollectedThisYear: Math.round((fees.receivedThisYear - fees.refundedThisYear) * 100) / 100,
        /* Of what was due this year (billed plus dues brought in), the share settled; dues moved
           into a later year count as not collected */
        collectionRate: collectionRate(fees)
      },
      exams: { papersInNext14Days: upcomingPapers }
    };
  },

  attendance: async (ctx, query) => {
    const year = yearOf(ctx);
    const { from, to } = await rangeOf(ctx, query);
    /* One query for the three lists: a view holds one of the school's connections, not all of them */
    const [{ bySection, trend, lowAttendance: low }, modes] = await Promise.all([
      q.attendanceReport(ctx.tenantId, year.id, from, to, { threshold: query.threshold, minDays: query.minDays }),
      attendanceModeService.segments(ctx, from, to)
    ]);
    return {
      from,
      to,
      threshold: query.threshold,
      /* The school's modes over the range (one mode for every section): [{ mode, from, to }] */
      modes,
      bySection,
      trend,
      lowAttendance: low
    };
  },

  fees: async (ctx, query) => {
    const year = yearOf(ctx);
    const { from, to, today } = await rangeOf(ctx, query);
    const timezone = (await getTenant(ctx.tenantId))?.timezone ?? "UTC";
    const [byMonth, byMethod, byClass, concessionsByCategory, defaulters] = await Promise.all([
      q.collectionsByMonth(ctx.tenantId, from, to, timezone),
      q.collectionsByMethod(ctx.tenantId, from, to, timezone),
      q.feesByClass(ctx.tenantId, year.id),
      q.concessionsByCategory(ctx.tenantId, year.id),
      q.defaulters(ctx.tenantId, year.id, today, { limit: query.defaulterLimit })
    ]);
    return {
      from,
      to,
      collections: { byMonth, byMethod },
      byClass,
      concessions: { byCategory: concessionsByCategory },
      defaulters
    };
  },

  /* Result analysis of one exam across every section that sat it, under each section's result policy */
  academics: async (ctx, { examId }) => {
    const exam = await examService.getById(ctx, examId);
    const sheets = await reportCardService.forExam(ctx, exam);

    const subjects = new Map();
    for (const sheet of sheets) {
      for (const s of sheet.statistics.subjects) {
        const entry = subjects.get(s.subject.id) ?? { subject: s.subject, averages: [] };
        if (s.average !== null) entry.averages.push(s.average);
        subjects.set(s.subject.id, entry);
      }
    }
    const students = sheets.flatMap(sheet => sheet.students.map(st => ({ ...st, section: sheet.section.name })));
    const decided = students.filter(s => s.result !== "INCOMPLETE");
    const count = result => decided.filter(s => s.result === result).length;
    const gpas = students.map(s => s.gpa).filter(g => g !== null && g !== undefined);

    return {
      exam: { id: exam.id, examName: exam.examName, resultsPublishedAt: exam.resultsPublishedAt },
      overall: {
        students: students.length,
        passed: count("PASS"),
        compartment: count("COMPARTMENT"),
        failed: count("FAIL"),
        incomplete: students.length - decided.length,
        passPercentage: decided.length ? Math.round((count("PASS") / decided.length) * 1000) / 10 : null,
        averageGpa: gpas.length ? Math.round((gpas.reduce((a, b) => a + b, 0) / gpas.length) * 100) / 100 : null
      },
      bySection: sheets.map(sheet => ({
        section: sheet.section,
        policy: { id: sheet.policy.id, name: sheet.policy.name, gradingMode: sheet.policy.gradingMode },
        ...sheet.statistics,
        subjects: undefined
      })),
      bySubject: [...subjects.values()].map(({ subject, averages }) => ({
        subject,
        averageMarks: averages.length
          ? Math.round((averages.reduce((a, b) => a + b, 0) / averages.length) * 100) / 100
          : null
      })),
      toppers: students
        .filter(s => s.percentage !== null)
        .sort((a, b) => (b.gpa ?? 0) - (a.gpa ?? 0) || b.percentage - a.percentage)
        .slice(0, 10)
        .map(s => ({
          studentId: s.studentId,
          firstName: s.firstName,
          lastName: s.lastName,
          section: s.section,
          percentage: s.percentage,
          grade: s.grade,
          gpa: s.gpa,
          result: s.result
        }))
    };
  },

  /* Sections of the year (used by exports) */
  sections: ctx => sectionService.findAllInYear(ctx, yearOf(ctx).id)
};
