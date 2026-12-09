import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { SubjectRef } from "../../subjects/validators/subject.responses.js";
import { diaryEntries, diarySignatures } from "../models/diary.schema.js";

/* What /api/v1/academics/diary and the family portal's diary pages answer (AUD-174) */
const DiaryPerson = z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() });

/* A line of the day: for the whole section, or a note to one student */
export const DiaryEntry = named(
  "DiaryEntry",
  tableRow(diaryEntries).extend({
    subject: SubjectRef.nullable(),
    /* A note to one student */
    student: z
      .object({
        id: wire.id(),
        admissionNumber: z.string(),
        user: z.object({ firstName: z.string(), lastName: z.string() })
      })
      .nullable(),
    writer: DiaryPerson.nullable()
  })
);

/* The staff view: whether the caller may change the line */
export const DiaryEntryStaff = named("DiaryEntryStaff", DiaryEntry.extend({ canEdit: z.boolean() }));

export const DiarySignature = named(
  "DiarySignature",
  tableRow(diarySignatures).extend({ signer: DiaryPerson.nullable() })
);

/* Homework set that day */
const DiaryHomework = z.object({
  id: wire.id(),
  title: z.string(),
  dueDate: wire.date(),
  subject: SubjectRef.nullable()
});

export const DiaryDay = named(
  "DiaryDay",
  z.object({
    date: wire.date(),
    sectionId: wire.id(),
    entries: z.array(DiaryEntryStaff),
    homework: z.array(DiaryHomework),
    signatures: z.object({ students: z.number().int(), signed: z.number().int(), notes: z.number().int() })
  })
);

/* GET …/signatures: every student of the section and their parent's signature of the day */
export const DiarySignatureRow = named(
  "DiarySignatureRow",
  z.object({
    studentId: wire.id(),
    rollNumber: z.string().nullable(),
    admissionNumber: z.string().nullable(),
    firstName: z.string(),
    lastName: z.string(),
    signature: DiarySignature.nullable(),
    /* The diary changed after the parent signed */
    changedSinceSigned: z.boolean()
  })
);

export const FamilyDiaryDay = named(
  "FamilyDiaryDay",
  z.object({
    date: wire.date(),
    sectionId: wire.id(),
    entries: z.array(DiaryEntry),
    homework: z.array(DiaryHomework),
    signature: DiarySignature.nullable(),
    changedSinceSigned: z.boolean()
  })
);

export const diaryResponses = {
  entry: DiaryEntryStaff,
  days: z.array(z.object({ date: wire.date(), entries: z.number().int(), signed: z.number().int() })),
  day: DiaryDay,
  signatures: z.array(DiarySignatureRow),
  familyDays: z.array(
    z.object({
      date: wire.date(),
      entries: z.number().int(),
      signedAt: wire.dateTime().nullable(),
      changedSinceSigned: z.boolean()
    })
  ),
  familyDay: FamilyDiaryDay,
  signature: DiarySignature,
  removed: z.null()
};
