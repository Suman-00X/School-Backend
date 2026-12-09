import { hasPermission } from "../../../../common/auth/grants.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addDays } from "../../../../common/utils/date.util.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { attendanceService, lowAttendanceService } from "../../../academics/attendance/index.js";
import { diaryService } from "../../../academics/diary/index.js";
import { homeworkService } from "../../../academics/homework/index.js";
import { feesService } from "../../fees/services/fees.service.js";
import { FEES_PERMISSIONS } from "../../fees/permissions/fees.permissions.js";
import { PORTAL_DIARY_PERMISSIONS } from "../../diary/permissions/diary.permissions.js";
import { PORTAL_HOMEWORK_PERMISSIONS } from "../../homework/permissions/homework.permissions.js";
import { learningService } from "./learning.service.js";

/* Days a family checks for unsigned diary entries: the last week, today included */
const DIARY_DAYS = 7;
const PAYABLE = new Set(["ISSUED", "PARTIALLY_PAID"]);

const attendanceSummary = (attendance, today) => {
  const month = today.slice(0, 7);
  const inMonth = attendance.days.filter(day => day.date.startsWith(month));
  return {
    today: attendance.days.find(day => day.date === today)?.status ?? null,
    month: {
      present: inMonth.filter(day => ["PRESENT", "LATE", "HALF_DAY"].includes(day.status)).length,
      absent: inMonth.filter(day => day.status === "ABSENT").length
    },
    percentage: attendance.percentage ?? null
  };
};

const feesSummary = statement => ({
  currency: statement.currency,
  balance: statement.totals.balance,
  overdue: statement.totals.overdue,
  invoices: statement.invoices.length,
  /* An invoice can be paid online now (Pay shows only when the school takes online payments) */
  payable: statement.invoices.some(invoice => invoice.balance > 0 && PAYABLE.has(invoice.status)),
  onlinePayments: statement.onlinePayments
});

const homeworkSummary = ({ rows, meta }) => ({
  pending: meta.total,
  next: rows[0] ? { id: rows[0].id, title: rows[0].title, dueDate: rows[0].dueDate } : null
});

const diarySummary = days => {
  const written = days.filter(day => day.entries > 0);
  return {
    /* Days with entries not signed yet, or changed since they were signed */
    toSign: written.filter(day => !day.signedAt || day.changedSinceSigned).length,
    latest:
      written
        .map(day => day.date)
        .sort()
        .at(-1) ?? null
  };
};

/* GET /me/overview (O2): the family home in one request instead of /me/students followed by
   four or five reads per child. The same reads as the child pages, run side by side, each
   only when the caller may see that page (null otherwise), always for the current year:
   - students: as /me/students
   - attendanceAlerts: as /me/attendance-alerts (from the attendance read here, not again)
   - summaries: per student, attendance today and this month, fees due, homework pending,
     diary days to sign (attendance, homework and diary null when not enrolled this year) */
export const familyOverviewService = {
  overview: async ctx => {
    const [students, year, today, canFees, canHomework, canDiary] = await Promise.all([
      learningService.students(ctx),
      academicYearService.findCurrent(ctx),
      tenantToday(ctx.tenantId),
      hasPermission(ctx, FEES_PERMISSIONS.read),
      hasPermission(ctx, PORTAL_HOMEWORK_PERMISSIONS.read),
      hasPermission(ctx, PORTAL_DIARY_PERMISSIONS.read)
    ]);
    /* The year-bound reads expect the year as the X-Academic-Year-Id middleware sets it */
    const inYear = year && { ...ctx, academicYear: year, academicYearId: year.id };
    const attendanceOf = new Map();

    const summaries = await Promise.all(
      students.map(async student => {
        const enrolled = Boolean(student.current && inYear);
        const [attendance, fees, homework, diary] = await Promise.all([
          enrolled ? attendanceService.studentAttendance(inYear, student.id, { academicYearId: year.id }) : null,
          canFees && year ? feesService.statement(ctx, student.id, { academicYearId: year.id }) : null,
          enrolled && canHomework
            ? homeworkService.forStudent(inYear, student.id, { status: "pending", page: 1, limit: 1 })
            : null,
          enrolled && canDiary
            ? diaryService.daysForStudent(inYear, student.id, { from: addDays(today, 1 - DIARY_DAYS), to: today })
            : null
        ]);
        if (attendance) attendanceOf.set(student.id, attendance);
        return {
          studentId: student.id,
          attendance: attendance && attendanceSummary(attendance, today),
          fees: fees && feesSummary(fees),
          homework: homework && homeworkSummary(homework),
          diary: diary && diarySummary(diary)
        };
      })
    );

    return {
      today,
      students,
      attendanceAlerts: await lowAttendanceService.forStudents(ctx, students, { attendanceOf }),
      summaries
    };
  }
};
