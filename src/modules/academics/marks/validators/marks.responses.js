import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import {
  ABSENCE_REASONS,
  EXAM_TYPES,
  PAPER_COMPONENTS,
  PAPER_GRADING_TYPES
} from "../../shared/constants/academic.constants.js";

/* What /api/v1/academics/marks answers (AUD-174) */

const marksFields = {
  academicYearId: wire.id(),
  studentId: wire.id(),
  examPaperId: wire.id(),
  /* null: absent, or a paper graded without marks */
  marksObtained: z.number().nullable(),
  grade: z.string().nullable(),
  /* true: given by the teacher (always for GRADE papers); false: worked out from the marks */
  gradeIsManual: z.boolean(),
  isAbsent: z.boolean(),
  /* null on older absent rows means ABSENT */
  absenceReason: z.enum(ABSENCE_REASONS).nullable(),
  /* The teacher who evaluated it (null: recorded by someone who is not a teacher) */
  evaluatedBy: wire.id().nullable(),
  evaluatedAt: wire.dateTime().nullable(),
  remarks: z.string().nullable(),
  examPaper: z.object({
    id: wire.id(),
    displayCode: z.string(),
    component: z.enum(PAPER_COMPONENTS).nullable(),
    gradingType: z.enum(PAPER_GRADING_TYPES),
    /* null for GRADE papers */
    maxMarks: z.number().nullable(),
    passMarks: z.number().nullable(),
    exam: z.object({ id: wire.id(), examName: z.string(), examType: z.enum(EXAM_TYPES).nullable() }),
    subject: z.object({ id: wire.id(), subjectName: z.string(), subjectCode: z.string() })
  })
};

/* A student's result in one exam paper, with the paper */
export const MarksEntry = named("MarksEntry", record(marksFields));

/* GET /marks rows: the entry, its paper and the student */
export const MarksRow = named(
  "MarksRow",
  record({
    ...marksFields,
    student: z.object({ id: wire.id(), admissionNumber: z.string(), user: wire.personName() })
  })
);

export const MarksSaved = named("MarksSaved", z.object({ created: z.number().int(), updated: z.number().int() }));

export const marksResponses = {
  one: MarksEntry,
  many: z.array(MarksRow),
  saved: MarksSaved
};
