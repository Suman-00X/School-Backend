import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";
import { exams } from "../models/exam.schema.js";
import { examPapers } from "../models/examPaper.schema.js";

/* What /api/v1/academics/exams and its papers answer (AUD-174) */
export const Exam = named("Exam", tableRow(exams));

export const ExamPaper = named("ExamPaper", tableRow(examPapers));

/* GET /exams/:examId/papers rows */
export const ExamPaperRow = named(
  "ExamPaperRow",
  tableRow(examPapers).extend({
    section: z.object({ id: wire.id(), sectionName: z.string(), classId: wire.id() }),
    subject: SubjectRef
  })
);

export const examResponses = {
  one: Exam,
  many: z.array(Exam),
  paper: ExamPaper,
  papers: z.array(ExamPaperRow),
  removed: z.null()
};
