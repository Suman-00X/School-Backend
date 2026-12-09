import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";
import { ASSESSMENT_MARK_STATUSES } from "../../shared/constants/academic.constants.js";
import { assessments } from "../models/assessment.schema.js";

/* What /api/v1/academics/assessments answers (AUD-174): teacher assessments (tests, projects,
   homework) that count toward a bucket of an assessment scheme */

/* A bucket of a scheme; locked while the scheme's results are published */
export const AssessmentBucket = named(
  "AssessmentBucket",
  z.object({
    id: wire.id(),
    name: z.string(),
    weight: z.number(),
    scheme: z.object({ id: wire.id(), name: z.string(), resultsPublishedAt: wire.dateTime().nullable() }),
    locked: z.boolean()
  })
);

/* An item as POST, PATCH and DELETE give it (homework links give it without section and subject) */
export const AssessmentItem = named(
  "AssessmentItem",
  tableRow(assessments).extend({ bucket: AssessmentBucket.nullable() })
);

export const AssessmentDetail = named(
  "AssessmentDetail",
  AssessmentItem.extend({
    section: z.object({ id: wire.id(), sectionName: z.string(), classId: wire.id() }),
    subject: SubjectRef
  })
);

export const AssessmentRow = named("AssessmentRow", AssessmentDetail.extend({ entries: z.number().int() }));

/* GET /:assessmentId/marks: every student of the section (those who left too) */
export const AssessmentMarks = named(
  "AssessmentMarks",
  z.object({
    assessment: AssessmentDetail,
    students: z.array(
      z.object({
        studentId: wire.id(),
        rollNumber: z.string().nullable(),
        firstName: z.string(),
        lastName: z.string(),
        enrollmentStatus: z.string(),
        /* null: no entry */
        status: z.enum(ASSESSMENT_MARK_STATUSES).nullable(),
        marksObtained: z.number().nullable(),
        remarks: z.string().nullable(),
        /* null: no entry, or dropped from the average */
        percentage: z.number().nullable(),
        /* The entry's version: sent back as `version` when saving it (null: no entry) */
        version: wire.dateTime().nullable()
      })
    )
  })
);

export const assessmentResponses = {
  buckets: z.array(AssessmentBucket),
  one: AssessmentDetail,
  many: z.array(AssessmentRow),
  marks: AssessmentMarks,
  marksSaved: z.object({ created: z.number().int(), updated: z.number().int(), cleared: z.number().int() }),
  removed: z.null()
};
