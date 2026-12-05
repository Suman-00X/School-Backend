import { z } from "../../../../common/validation/zod.js";
import {
  birthDate,
  date,
  email,
  id,
  listQuery,
  optionalText,
  phone,
  text
} from "../../../../common/validation/schemas.js";
import { GENDERS, PARENT_RELATIONS } from "../../../users/shared/constants/user.constants.js";
import { STUDENT_FIELD_NAMES } from "../../shared/utils/studentFields.util.js";
import { IMPORT_STATUSES } from "../models/importJob.model.js";

/* An empty cell is a missing value */
const blank = schema => z.preprocess(v => (typeof v === "string" && !v.trim() ? undefined : v), schema);

/* One CSV row of a student import (headers are camel-cased: "First Name" -> firstName) */
export const studentRowSchema = z
  .object({
    firstName: text(100),
    lastName: text(100),
    /* Optional (AUD-013): a student needs no email */
    email: blank(email().optional()),
    phone: blank(phone().optional()),
    gender: z.string().trim().toUpperCase().pipe(z.enum(GENDERS)).optional(),
    dob: birthDate().optional(),
    admissionDate: date().optional(),
    /* Spreadsheets may write the ids with spaces ("2024 0000 001") */
    pen: z
      .string()
      .transform(v => v.replace(/\s/g, ""))
      .pipe(z.string().regex(/^\d{11}$/, "must be the 11-digit PEN from UDISE+"))
      .optional(),
    apaarId: z
      .string()
      .transform(v => v.replace(/\s/g, ""))
      .pipe(z.string().regex(/^\d{12}$/, "must be the 12-digit APAAR id"))
      .optional(),
    className: text(50),
    sectionName: z.string().trim().toUpperCase().min(1).max(5),
    parentFirstName: optionalText(100),
    parentLastName: optionalText(100),
    parentEmail: blank(email().optional()),
    parentPhone: blank(phone().optional()),
    parentRelation: z.string().trim().toUpperCase().pipe(z.enum(PARENT_RELATIONS)).optional()
  })
  .refine(
    row => !(row.parentEmail || row.parentPhone) || (row.parentRelation && row.parentFirstName && row.parentLastName),
    {
      path: ["parentEmail"],
      message: "(or parentPhone) needs parentFirstName, parentLastName and parentRelation"
    }
  );

/* The downloadable template: every column with its example, in column order. The header and
   the sample row both come from this one list, so they cannot drift apart (AUD-116). The
   example is a Class 1 child (6 when a June-to-March year starts this calendar year: the
   admission age rule) admitted today; PEN and APAAR id are left empty (optional). */
const TEMPLATE = [
  ["firstName", () => "Asha"],
  ["lastName", () => "Rao"],
  ["email", () => "asha.rao@example.com"],
  ["phone", () => "+91 98765 43210"],
  ["gender", () => "FEMALE"],
  ["dob", today => `${Number(today.slice(0, 4)) - 6}-04-12`],
  ["admissionDate", today => today],
  ["pen", () => ""],
  ["apaarId", () => ""],
  ["className", () => "Class 1"],
  ["sectionName", () => "A"],
  ["parentFirstName", () => "Meera"],
  ["parentLastName", () => "Rao"],
  ["parentEmail", () => "meera.rao@example.com"],
  ["parentPhone", () => "+91 98765 43211"],
  ["parentRelation", () => "MOTHER"]
];

/* Column order of the downloadable template */
export const STUDENT_TEMPLATE_COLUMNS = TEMPLATE.map(([column]) => column);

/* The template's example row, column by column ("YYYY-MM-DD" today) */
export const studentTemplateSample = today => TEMPLATE.map(([, sample]) => sample(today));

/* field -> sheet column header (null unmaps a field) */
const mapping = z.partialRecord(z.enum(STUDENT_FIELD_NAMES), z.string().trim().min(1).max(200).nullable());

/* Multipart forms carry the mapping as a JSON string */
const mappingField = z
  .string()
  .transform((text, ctx) => {
    try {
      return JSON.parse(text);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a JSON object" });
      return z.NEVER;
    }
  })
  .pipe(mapping);

const importParams = z.object({ importId: z.string().regex(/^[0-9a-f]{24}$/, "must be a valid import id") });

export const importValidators = {
  createStudents: {
    query: z.object({ academicYearId: id().optional() }),
    body: z.object({ mapping: mappingField.optional() })
  },
  updateMapping: { params: importParams, body: z.object({ mapping }) },
  list: { query: listQuery({ status: z.enum(IMPORT_STATUSES).optional() }) },
  getById: { params: importParams }
};
