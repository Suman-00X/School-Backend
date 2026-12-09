import { and, eq, inArray, max, or, sql } from "drizzle-orm";
import { db, transaction } from "../../../../common/database/postgres.js";
import { isVersion } from "../../../../common/database/repository.js";
import { AppError, ERROR_CODES, notFound, staleVersion, unprocessable } from "../../../../common/http/errors.js";
import { lockKey } from "../../shared/utils/locks.util.js";
import { academicYearService } from "../../academic-years/index.js";
import { teacherService } from "../../../users/teachers/index.js";
import { enrollmentService } from "../../enrollments/index.js";
import { examPaperService, examService } from "../../exams/index.js";
import { examPapers } from "../../exams/models/examPaper.schema.js";
import { gradingService } from "../../grading/index.js";
import { resultPolicyService } from "../../result-policies/index.js";
import { sectionService } from "../../sections/index.js";
import { teachingScope } from "../../teacher-assignments/index.js";
import { marks } from "../models/marks.schema.js";
import { marksRepository } from "../repositories/marks.repository.js";

const withStudent = {
  student: {
    columns: { id: true, admissionNumber: true },
    with: { user: { columns: { firstName: true, lastName: true } } }
  }
};

const withPaper = {
  examPaper: {
    columns: { id: true, displayCode: true, component: true, gradingType: true, maxMarks: true, passMarks: true },
    with: {
      exam: { columns: { id: true, examName: true, examType: true } },
      subject: { columns: { id: true, subjectName: true, subjectCode: true } }
    }
  }
};

/* Per-request memo of papers and grade scales (bulk entry hits the same ones).
   The scale follows the result policy: the exam's own scale, else the policy's, else the default. */
const loader = ctx => {
  const papers = new Map();
  const scales = new Map();
  return {
    paper: async id => {
      if (!papers.has(id)) papers.set(id, await examPaperService.findById(ctx, id));
      return papers.get(id);
    },
    scalesFor: paper => {
      const key = `${paper.examId}:${paper.sectionId}`;
      if (!scales.has(key)) {
        scales.set(
          key,
          (async () => {
            const [exam, section] = await Promise.all([
              examService.findById(ctx, paper.examId),
              sectionService.findById(ctx, paper.sectionId)
            ]);
            const { policy } = await resultPolicyService.resolve(ctx, {
              examId: paper.examId,
              classId: section?.classId
            });
            const scale = await gradingService.resolveScale(ctx, exam?.gradeScaleId ?? policy.gradeScaleId);
            const coScale = policy.coScholasticScaleId
              ? await gradingService.resolveScale(ctx, policy.coScholasticScaleId)
              : scale;
            return { scale, coScale };
          })()
        );
      }
      return scales.get(key);
    }
  };
};

/* Grade-only papers take a grade from the co-scholastic scale (when the school has one) */
const gradeOnly = async (entry, paper, load) => {
  if (entry.marksObtained !== undefined) {
    throw unprocessable(`${paper.displayCode} is graded without marks: send a grade instead of marksObtained`);
  }
  if (entry.isAbsent) return null;
  if (!entry.grade) throw unprocessable(`${paper.displayCode} is graded without marks: grade is required`);
  const { coScale } = await load.scalesFor(paper);
  const band = gradingService.bandForGrade(coScale, entry.grade);
  if (coScale && !band) {
    throw unprocessable(
      `Grade ${entry.grade} is not on the ${coScale.name} scale (${[...coScale.bands]
        .sort((a, b) => b.minPercent - a.minPercent)
        .map(b => b.grade)
        .join(", ")})`
    );
  }
  return band?.grade ?? entry.grade;
};

/* Check one entry against its paper and build the row to save */
export const buildRow = async (ctx, entry, evaluatedBy, load) => {
  /* AUD-137: marks or a grade with an absence used to be dropped silently; refused (422) */
  if (entry.isAbsent && ((entry.marksObtained !== undefined && entry.marksObtained !== null) || (entry.grade !== undefined && entry.grade !== null))) {
    throw unprocessable("An absent student has no marks or grade: send marks or isAbsent: true, not both");
  }
  const paper = await load.paper(entry.examPaperId);
  if (!paper) throw unprocessable("examPaperId does not refer to an existing exam paper");

  await teachingScope.assertSection(ctx, paper.sectionId, { subjectId: paper.subjectId });

  const enrolled = await enrollmentService.isStudentInSection(
    ctx,
    entry.studentId,
    paper.sectionId,
    paper.academicYearId
  );
  if (!enrolled) throw unprocessable("The student is not enrolled in this paper's section");

  let grade = null;
  let gradeIsManual = false;
  if (paper.gradingType === "GRADE") {
    grade = await gradeOnly(entry, paper, load);
    gradeIsManual = grade !== null;
  } else {
    if (!entry.isAbsent && entry.marksObtained === undefined) {
      throw unprocessable(
        `${paper.displayCode} is marked out of ${paper.maxMarks}: send marksObtained (a grade alone is for papers graded without marks)`
      );
    }
    if (!entry.isAbsent && entry.marksObtained > paper.maxMarks) {
      throw unprocessable(`marksObtained cannot exceed the paper's maximum of ${paper.maxMarks}`);
    }
    /* An explicit grade wins; otherwise grade from the scale */
    grade = entry.grade ?? null;
    gradeIsManual = Boolean(grade);
    if (!grade && !entry.isAbsent) {
      const { scale } = await load.scalesFor(paper);
      grade = gradingService.gradeFor(scale, (entry.marksObtained / paper.maxMarks) * 100)?.grade ?? null;
    }
  }

  return {
    academicYearId: paper.academicYearId,
    studentId: entry.studentId,
    examPaperId: entry.examPaperId,
    marksObtained: entry.isAbsent || paper.gradingType === "GRADE" ? null : entry.marksObtained,
    isAbsent: entry.isAbsent,
    absenceReason: entry.isAbsent ? (entry.absenceReason ?? "ABSENT") : null,
    grade,
    gradeIsManual,
    remarks: entry.remarks ?? null,
    evaluatedBy: evaluatedBy ?? null,
    evaluatedAt: new Date()
  };
};

/* Save checked rows: one transaction holding a lock per paper, so two saves of a paper's marks
   run one after the other. An entry that carries `version` (the updatedAt the client read, null
   when it had no marks) is refused with 409 VERSION_CONFLICT when someone saved it since; the
   details list each such entry with its marks as they are now. Nothing is saved then. */
const save = (ctx, entries, rows, { fieldOf = index => `marks.${index}` } = {}) =>
  transaction(async tx => {
    for (const paperId of [...new Set(rows.map(row => row.examPaperId))].sort()) {
      await lockKey(tx, "marks", ctx.tenantId, paperId);
    }
    const versioned = entries
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.version !== undefined);
    if (versioned.length) {
      const saved = await marksRepository.findMany(ctx.tenantId, {
        conditions: [
          inArray(marks.examPaperId, [...new Set(versioned.map(({ entry }) => entry.examPaperId))]),
          inArray(marks.studentId, [...new Set(versioned.map(({ entry }) => entry.studentId))])
        ],
        dbc: tx
      });
      const byPair = new Map(saved.map(row => [`${row.studentId}:${row.examPaperId}`, row]));
      const stale = versioned
        .map(({ entry, index }) => ({
          index,
          current: byPair.get(`${entry.studentId}:${entry.examPaperId}`) ?? null,
          entry
        }))
        .filter(({ entry, current }) =>
          entry.version === null ? current !== null : !isVersion(current?.updatedAt, entry.version)
        );
      if (stale.length) {
        const shown = ({ marksObtained, isAbsent, grade }) =>
          isAbsent ? "absent" : marksObtained !== null ? `${Number(marksObtained)}` : (grade ?? "no marks");
        throw staleVersion(null, {
          message:
            entries.length === 1
              ? "These marks were changed by someone else after you opened them, so yours were not saved. Reload to see the current marks, then make your change again."
              : `${stale.length} of these marks ${stale.length === 1 ? "was" : "were"} changed by someone else after you opened them, so nothing was saved. Reload to see the current marks, then make your changes again.`,
          details: stale.map(({ index, current }) => ({
            location: "body",
            field: fieldOf(index),
            message: current ? `was changed by someone else (now ${shown(current)})` : "was cleared by someone else",
            current
          }))
        });
      }
    }
    return marksRepository.upsert(ctx.tenantId, rows, { dbc: tx });
  });

/* Teacher profile of the signed-in user (admins and principals have none) */
const evaluatorOf = async ctx => (await teacherService.findByUserId(ctx, ctx.userId))?.id;

/* The exam papers a teacher may see marks of: every paper of the sections they are class
   teacher of, and the papers of the subjects they teach elsewhere (deputies included) */
const papersInScope = scope => {
  const visible = [
    scope.classTeacherOf.size && inArray(examPapers.sectionId, [...scope.classTeacherOf]),
    ...[...scope.subjectsBySection]
      .filter(([sectionId, subjects]) => subjects.size && !scope.classTeacherOf.has(sectionId))
      .map(([sectionId, subjects]) =>
        and(eq(examPapers.sectionId, sectionId), inArray(examPapers.subjectId, [...subjects]))
      )
  ].filter(Boolean);
  return visible.length ? or(...visible) : sql`false`;
};

export const marksService = {
  /* -> { marks, created } */
  record: async (ctx, entry) => {
    const row = await buildRow(ctx, entry, await evaluatorOf(ctx), loader(ctx));
    const [{ id, created }] = await save(ctx, [entry], [row], { fieldOf: () => "version" });
    return { marks: await marksRepository.findById(ctx.tenantId, id, { with: withPaper }), created };
  },

  /* All or nothing, like the other bulk endpoints: every entry is checked, and when any
     is refused nothing is saved and every refused entry is listed (details: marks.<index>).
     -> { created, updated } */
  recordMany: async (ctx, entries) => {
    const evaluatedBy = await evaluatorOf(ctx);
    const load = loader(ctx);
    const rows = [];
    const refused = [];
    for (const [index, entry] of entries.entries()) {
      try {
        rows.push(await buildRow(ctx, entry, evaluatedBy, load));
      } catch (error) {
        if (!error.status) throw error;
        refused.push({ index, status: error.status, message: error.message });
      }
    }
    if (refused.length) {
      /* One status when every refusal agrees (all 403), else 422 */
      const status = refused.every(r => r.status === refused[0].status) ? refused[0].status : 422;
      const summary = refused
        .slice(0, 3)
        .map(r => `marks[${r.index}]: ${r.message}`)
        .join("; ");
      throw new AppError(
        status,
        status === 403 ? ERROR_CODES.FORBIDDEN : ERROR_CODES.UNPROCESSABLE_ENTITY,
        `${refused.length} of ${entries.length} entries cannot be saved, so none were: ${summary}${refused.length > 3 ? "; ..." : ""}`,
        refused.map(r => ({ location: "body", field: `marks.${r.index}`, message: r.message }))
      );
    }

    const result = await save(ctx, entries, rows);
    const created = result.filter(row => row.created).length;
    return { created, updated: result.length - created };
  },

  /* Year-scoped: one student's marks, one paper's or one section's (any combination),
     optionally for one exam. A teacher reads the sections they teach, and in them only the
     papers they may see (AUD-070, as report cards, D-11): the class teacher every subject of
     the section, a subject teacher or deputy the subjects they teach there. Asking for a paper
     of another subject is 403; a section or student lists only the visible papers' marks. */
  list: async (ctx, { page, limit, studentId, examPaperId, sectionId, examId }) => {
    const paper = examPaperId ? await examPaperService.findById(ctx, examPaperId) : null;
    if (examPaperId && !paper) throw notFound("Exam paper");
    const scope = await teachingScope.of(ctx);
    if (scope) {
      const enrollment = studentId && (await enrollmentService.findForStudent(ctx, studentId, ctx.academicYearId));
      if (enrollment) await teachingScope.assertSection(ctx, enrollment.sectionId);
      if (paper) await teachingScope.assertSection(ctx, paper.sectionId, { subjectId: paper.subjectId });
      if (sectionId) await teachingScope.assertSection(ctx, sectionId);
    }
    const papersWhere = [
      examId && eq(examPapers.examId, examId),
      sectionId && eq(examPapers.sectionId, sectionId),
      scope && papersInScope(scope)
    ].filter(Boolean);
    return marksRepository.list(ctx.tenantId, {
      page,
      limit,
      with: { ...withPaper, ...withStudent },
      conditions: [
        eq(marks.academicYearId, ctx.academicYearId),
        studentId && eq(marks.studentId, studentId),
        examPaperId && eq(marks.examPaperId, examPaperId),
        papersWhere.length &&
          inArray(
            marks.examPaperId,
            db
              .select({ id: examPapers.id })
              .from(examPapers)
              .where(and(...papersWhere))
          )
      ].filter(Boolean)
    });
  },

  /* Clear one entry (the student has no result in the paper again): who may record it may
     clear it; archived years are read-only. Recording it again brings the row back. */
  remove: async (ctx, marksId) => {
    const entry = await marksRepository.findById(ctx.tenantId, marksId, { with: withPaper });
    if (!entry) throw notFound("Marks");
    await academicYearService.assertWritable(ctx, entry.academicYearId);
    const paper = await examPaperService.findById(ctx, entry.examPaperId);
    if (paper) await teachingScope.assertSection(ctx, paper.sectionId, { subjectId: paper.subjectId });
    await marksRepository.softDelete(ctx.tenantId, marksId);
    return entry;
  },

  /* For other submodules */

  /* Every mark recorded for a set of papers */
  findForPapers: (ctx, paperIds) =>
    paperIds.length
      ? marksRepository.findMany(ctx.tenantId, { conditions: [inArray(marks.examPaperId, paperIds)] })
      : [],

  hasMarksForPaper: (ctx, paperId) => marksRepository.exists(ctx.tenantId, [eq(marks.examPaperId, paperId)]),

  /* Any marks on the exam's current papers */
  hasMarksForExam: (ctx, examId) =>
    marksRepository.exists(ctx.tenantId, [
      inArray(
        marks.examPaperId,
        db
          .select({ id: examPapers.id })
          .from(examPapers)
          .where(
            and(eq(examPapers.tenantId, ctx.tenantId), eq(examPapers.examId, examId), eq(examPapers.isActive, true))
          )
      )
    ]),

  highestForPaper: async (ctx, paperId) => {
    const [row] = await db
      .select({ highest: max(marks.marksObtained) })
      .from(marks)
      .where(and(eq(marks.tenantId, ctx.tenantId), eq(marks.isActive, true), eq(marks.examPaperId, paperId)));
    return row?.highest === null || row?.highest === undefined ? null : Number(row.highest);
  }
};
