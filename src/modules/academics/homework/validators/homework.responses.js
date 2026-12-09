import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { fileResponses } from "../../../files/documents/index.js";
import { AssessmentItem } from "../../assessments/validators/assessment.responses.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";
import { homeworkAssignments, homeworkSubmissions } from "../models/homework.schema.js";

/* What /api/v1/academics/homework and the family portal's homework pages answer (AUD-174) */

/* NOT_SUBMITTED, SUBMITTED, LATE, GRADED or RETURNED */
const SubmissionView = z.enum(["NOT_SUBMITTED", "SUBMITTED", "LATE", "GRADED", "RETURNED"]);

/* POST and PATCH: the homework and the assessment item it counts as, if any */
export const Homework = named(
  "Homework",
  tableRow(homeworkAssignments).extend({ assessment: AssessmentItem.nullable() })
);

export const HomeworkRow = named(
  "HomeworkRow",
  tableRow(homeworkAssignments).extend({
    subject: SubjectRef,
    submissions: z.object({ submitted: z.number().int(), graded: z.number().int() })
  })
);

export const HomeworkDetail = named(
  "HomeworkDetail",
  tableRow(homeworkAssignments).extend({
    subject: SubjectRef,
    attachments: fileResponses.attachments,
    assessment: AssessmentItem.nullable()
  })
);

export const HomeworkSubmission = named("HomeworkSubmission", tableRow(homeworkSubmissions));

export const HomeworkSubmissionWithFiles = named(
  "HomeworkSubmissionWithFiles",
  tableRow(homeworkSubmissions).extend({ attachments: fileResponses.attachments })
);

/* GET /:homeworkId/submissions: every student of the section and their submission */
export const HomeworkSubmissions = named(
  "HomeworkSubmissions",
  z.object({
    homework: z.object({
      id: wire.id(),
      title: z.string(),
      dueDate: wire.date(),
      maxMarks: z.number().nullable()
    }),
    students: z.array(
      z.object({
        studentId: wire.id(),
        rollNumber: z.string().nullable(),
        firstName: z.string(),
        lastName: z.string(),
        status: SubmissionView,
        submission: HomeworkSubmissionWithFiles.nullable()
      })
    )
  })
);

/* The family portal: a child's homework with their own submission */
export const MyHomeworkRow = named(
  "MyHomeworkRow",
  tableRow(homeworkAssignments).extend({
    subject: SubjectRef,
    myStatus: SubmissionView,
    mySubmission: HomeworkSubmission.nullable()
  })
);

export const MyHomeworkDetail = named(
  "MyHomeworkDetail",
  tableRow(homeworkAssignments).extend({
    subject: SubjectRef,
    attachments: fileResponses.attachments,
    mySubmission: HomeworkSubmissionWithFiles.nullable(),
    myStatus: SubmissionView
  })
);

export const homeworkResponses = {
  one: Homework,
  many: z.array(HomeworkRow),
  detail: HomeworkDetail,
  attachment: fileResponses.attachment,
  downloadLink: fileResponses.downloadLink,
  submissions: HomeworkSubmissions,
  graded: HomeworkSubmission,
  myMany: z.array(MyHomeworkRow),
  myDetail: MyHomeworkDetail,
  mySubmission: HomeworkSubmissionWithFiles,
  removed: z.null()
};
