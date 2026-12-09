import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { classSubjects } from "../models/classSubject.schema.js";
import { Subject } from "../../subjects/validators/subject.responses.js";

/* What /api/v1/academics/class-subjects answers (AUD-174). code: MA221, the subject's code,
   the class's place and 1 required / 0 optional */
const ClassSubjectSubject = Subject.pick({ id: true, subjectName: true, subjectCode: true, subjectType: true });

/* GET: a class's subjects, each with the class's sections and whether each is taught it */
export const ClassSubject = named(
  "ClassSubject",
  tableRow(classSubjects).extend({
    subject: ClassSubjectSubject,
    sections: z.array(
      z.object({
        id: wire.id(),
        sectionName: z.string(),
        /* null: the section is not taught it */
        sectionSubjectId: wire.id().nullable()
      })
    )
  })
);

/* POST and PATCH: the class subject and how many sections were given it */
export const ClassSubjectSaved = named(
  "ClassSubjectSaved",
  tableRow(classSubjects).extend({
    subject: ClassSubjectSubject,
    className: z.string(),
    sectionsAdded: z.number().int()
  })
);

export const classSubjectResponses = {
  saved: ClassSubjectSaved,
  many: z.array(ClassSubject),
  removed: z.null()
};
