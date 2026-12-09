import { z } from "../../../../common/validation/zod.js";
import { date, id, idParams, listQuery, optionalText, patchBody, text } from "../../../../common/validation/schemas.js";
import { parentProfileSchema } from "../../parents/index.js";
import { ADMISSION_TYPES } from "../../../academics/shared/index.js";
import {
  PARENT_RELATIONS,
  RELIGIONS,
  SOCIAL_CATEGORIES,
  STUDENT_LOGIN_MODES
} from "../../shared/constants/user.constants.js";
import { parentPersonSchema, studentPersonSchema } from "../../shared/validators/person.validator.js";
import { CONSENT_PURPOSES } from "../../../privacy/shared/index.js";

/* null or "" (an emptied field) clears an id entered by mistake */
const clearable = schema =>
  z.preprocess(v => (typeof v === "string" && !v.trim() ? null : v), schema.nullable().optional());

/* A code of a fixed list (social category, religion: AUD-143). The code or its label in any
   case is taken ("obc", "Hindu" -> "HINDU"); "" or null clears. */
export const coded = labels => {
  const byName = new Map(
    Object.entries(labels).flatMap(([code, label]) => [
      [code, code],
      [label.toUpperCase(), code]
    ])
  );
  return z.preprocess(
    value => {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      if (!trimmed) return null;
      return byName.get(trimmed.toUpperCase()) ?? trimmed;
    },
    z.enum(Object.keys(labels)).nullable().optional()
  );
};

/* The admission number is generated on admission (ADM26-0001) and never changes;
   one sent by a client is ignored, like any unknown field */
const profileSchema = z.object({
  admissionDate: date().optional(),
  bloodGroup: optionalText(10),
  category: coded(SOCIAL_CATEGORIES),
  religion: coded(RELIGIONS),
  pen: clearable(
    z
      .string()
      .trim()
      .regex(/^\d{11}$/, "must be the 11-digit PEN from UDISE+")
  ),
  apaarId: clearable(
    z
      .string()
      .trim()
      .regex(/^\d{12}$/, "must be the 12-digit APAAR id")
  ),
  apaarConsentOn: clearable(date()),
  motherTongue: optionalText(50),
  description: optionalText(),
  /* Why there is no parent or guardian on record (AUD-136): set at admission; the profile may
     change or clear it (null), e.g. once a parent is linked */
  noGuardianReason: optionalText(500),
  /* Own sign-in (AUD-013): CLASS (the class's setting), ALLOWED or NONE */
  studentLogin: z.enum(STUDENT_LOGIN_MODES).optional()
});

const parentLink = {
  relation: z.enum(PARENT_RELATIONS),
  isPrimaryContact: z.boolean().default(false)
};

/* A parent in an admission: an existing one by id, or a new one */
const admissionParent = z.union([
  z.object({ parentId: id(), ...parentLink }),
  z.object({ user: parentPersonSchema, profile: parentProfileSchema.default({}), ...parentLink })
]);

/* Consents on the admission form (privacy): the parent by position in `parents` */
const admissionConsent = z.object({
  purpose: z.enum(CONSENT_PURPOSES),
  status: z.enum(["GIVEN", "REFUSED"]),
  givenByParentIndex: z.number().int().min(0).max(3).optional()
});

const params = idParams("studentId");

export const studentValidators = {
  /* At least one parent or guardian (AUD-136), unless noGuardianReason says why the student
     has none on record (a child in care, a guardian to follow); the reason is kept on the
     student's record (no_guardian_reason) */
  admit: {
    body: z
      .object({
        user: studentPersonSchema,
        /* The reason is the top-level noGuardianReason here */
        profile: profileSchema.omit({ noGuardianReason: true }).default({}),
        parents: z.array(admissionParent).max(4).default([]),
        noGuardianReason: text(500).optional(),
        enrollment: z.object({
          academicYearId: id(),
          sectionId: id(),
          admissionType: z.enum(ADMISSION_TYPES).default("NEW"),
          /* A full section: an administrator admits over its capacity with a reason (AUD-053) */
          capacityOverrideReason: text(500).optional()
        }),
        consents: z
          .array(admissionConsent)
          .max(CONSENT_PURPOSES.length)
          .refine(list => new Set(list.map(c => c.purpose)).size === list.length, "one decision per purpose")
          .optional()
      })
      .refine(body => body.parents.length > 0 || body.noGuardianReason, {
        path: ["parents"],
        message: "must name at least one parent or guardian, or send noGuardianReason saying why there is none"
      })
      .refine(body => !(body.parents.length > 0 && body.noGuardianReason), {
        path: ["noGuardianReason"],
        message: "is only for a student admitted with no parent or guardian"
      })
  },
  /* search: name, admission number, student code, email, phone or current roll number */
  list: {
    query: listQuery(
      { search: z.string().trim().max(100).optional() },
      { sort: ["name", "admissionNumber", "studentCode", "admissionDate", "createdAt"] }
    )
  },
  getById: { params },
  update: { params, body: patchBody(profileSchema) },

  /* /students/:studentId/parents */
  listParents: { params, query: listQuery() },
  linkParent: { params, body: z.object({ parentId: id(), ...parentLink }) },
  unlinkParent: { params: idParams("studentId", "parentId") }
};
