/* Government exports: reads behind the files (students with their consents, who may be
   shared, days attended, exam or scheme results) */
import { notFound, unprocessable } from "../../../../common/http/errors.js";
import { attendanceService } from "../../../academics/attendance/index.js";
import { reportCardService, reportSnapshotService } from "../../../academics/report-cards/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { teachingScope } from "../../../academics/teacher-assignments/index.js";
import { governmentExportQueries } from "../repositories/governmentExport.queries.js";
import { consentService } from "../../../privacy/consents/index.js";
import { privacySettingsService } from "../../../privacy/settings/index.js";
import { studentService } from "../../../users/students/index.js";
import { REFUSAL } from "../utils/governmentExportFields.util.js";

export const yearOf = ctx => {
  if (!ctx.academicYear) throw unprocessable("No academic year for this export");
  return ctx.academicYear;
};

/* Each row carries the consents that govern the files (apaarConsent, udiseConsent) */
export const studentsOf = async (ctx, { sectionId }) => {
  if (sectionId && !(await sectionService.findById(ctx, sectionId))) throw notFound("Section");
  const rows = await governmentExportQueries.students(ctx.tenantId, yearOf(ctx).id, { sectionId });
  const consents = await consentService.statuses(
    ctx,
    rows.map(r => r.studentId)
  );
  /* PEN, APAAR id, category and religion are stored encrypted (users): plain in the files */
  return rows.map(studentService.openSensitive).map(r => ({
    ...r,
    apaarConsent: consents.get(r.studentId)?.GOV_APAAR ?? "NOT_RECORDED",
    udiseConsent: consents.get(r.studentId)?.GOV_UDISE ?? "NOT_RECORDED"
  }));
};

/* Who may go into a file (DECISIONS.md AR-C2B-4): a refused or withdrawn APAAR consent always
   keeps a student out of the APAAR file; with the school's governmentExportRequiresConsent,
   only students whose consent is given go in (UDISE+: GOV_UDISE, APAAR: GOV_APAAR) */
export const shareable = async (ctx, rows, kind) => {
  const { governmentExportRequiresConsent } = await privacySettingsService.options(ctx.tenantId);
  const consentOf = r => (kind === "apaar" ? r.apaarConsent : r.udiseConsent);
  return rows.filter(r => {
    if (kind === "apaar" && REFUSAL[r.apaarConsent]) return false;
    return !governmentExportRequiresConsent || consentOf(r) === "GIVEN";
  });
};

/* Days attended this year (4.5.2), whole days, per student of the sections in the file */
export const daysAttended = async (ctx, rows) => {
  const days = new Map();
  const sectionIds = [...new Set(rows.map(r => r.sectionId))];
  /* Every section at once, totalled in the database (AUD-020) */
  for (const sectionId of sectionIds) await teachingScope.assertSection(ctx, sectionId);
  const { sections } = await attendanceService.sectionsTotals(ctx, { academicYear: yearOf(ctx), sectionIds });
  for (const students of sections.values()) {
    for (const s of students) if (s.marked) days.set(s.studentId, Math.floor(s.attendedDays));
  }
  return days;
};

/* 4.5.1 from the report cards families see: each student's published card of the exam or
   scheme (PUBLISHED, so marks edited after publishing don't change the file); before an
   exam is published, or for a student its publication has no card for, the exam's live
   result (PROVISIONAL). A card failing its seal gives no result. A scheme is only taken
   published (its weighted result is what the year's report card says).
   -> { publication, resultOf: Map(studentId -> { result, percentage, resultSource }), tampered } */
export const resultsOf = async (ctx, rows, { exam, scheme }) => {
  const published = await reportSnapshotService.publishedReports(
    ctx,
    exam ? { examId: exam.id } : { schemeId: scheme.id },
    rows.map(r => r.studentId)
  );
  const resultOf = new Map();
  for (const [studentId, report] of published?.reports ?? [])
    resultOf.set(studentId, {
      result: report.result,
      percentage: report.display?.marks ? report.percentage : null,
      resultSource: "PUBLISHED"
    });
  const tampered = published?.tampered ?? new Set();
  const sectionOf = new Map(
    rows.filter(r => !resultOf.has(r.studentId) && !tampered.has(r.studentId)).map(r => [r.studentId, r.sectionId])
  );
  if (exam && sectionOf.size) {
    for (const sheet of await reportCardService.forExam(ctx, exam)) {
      for (const s of sheet.students)
        if (sectionOf.get(s.studentId) === sheet.section.id)
          resultOf.set(s.studentId, {
            result: s.result,
            percentage: sheet.display.marks ? s.percentage : null,
            resultSource: "PROVISIONAL"
          });
    }
  }
  return { publication: published?.publication ?? null, resultOf, tampered };
};
