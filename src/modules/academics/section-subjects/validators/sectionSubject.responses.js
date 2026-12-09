import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { sectionSubjects } from "../models/sectionSubject.schema.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";

/* What /api/v1/academics/section-subjects answers (AUD-174) */
export const SectionSubject = named("SectionSubject", tableRow(sectionSubjects));

export const SectionSubjectRow = named("SectionSubjectRow", tableRow(sectionSubjects).extend({ subject: SubjectRef }));

export const sectionSubjectResponses = {
  one: SectionSubject,
  many: z.array(SectionSubjectRow),
  removed: z.null()
};
