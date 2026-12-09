import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { subjects } from "../models/subject.schema.js";

/* What /api/v1/academics/subjects answers (AUD-174): a subject is school-wide, shared by every
   year. subjectCode: 2–6 letters, stored upper-case; isOptional is the default when a class is
   given it */
export const Subject = named("Subject", tableRow(subjects));

export const subjectResponses = {
  one: Subject,
  many: z.array(Subject),
  removed: z.null()
};

/* A subject as other answers embed it */
export const SubjectRef = named(
  "SubjectRef",
  z.object({ id: Subject.shape.id, subjectName: z.string(), subjectCode: z.string() })
);
