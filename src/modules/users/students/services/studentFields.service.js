import { hasPermission } from "../../../../common/auth/grants.js";
import { CONTACT_FIELDS, omitFields, withoutContact } from "../../shared/utils/fields.util.js";
import { STUDENT_PERMISSIONS } from "../permissions/student.permissions.js";

/* What a student record shows to whom (AR-C2A-1):
   - directory (users.students.read): id, codes, admission number and date, name, role
   - contact (users.students.readContact): the account's email and phone
   - sensitive (users.students.readSensitive): the fields below */
export const STUDENT_SENSITIVE_FIELDS = [
  "bloodGroup",
  "category",
  "religion",
  "pen",
  "apaarId",
  "apaarConsentOn",
  "motherTongue",
  "description",
  "noGuardianReason"
];

export const studentFields = {
  /* -> { contact, sensitive, parents }: what this caller may read beyond the directory */
  accessOf: async ctx => ({
    contact: await hasPermission(ctx, STUDENT_PERMISSIONS.readContact),
    sensitive: await hasPermission(ctx, STUDENT_PERMISSIONS.readSensitive),
    parents: await hasPermission(ctx, STUDENT_PERMISSIONS.readParents)
  }),

  /* The record as the caller may see it */
  view: (student, { contact, sensitive }) => {
    if (!student) return student;
    let shown = sensitive ? student : omitFields(student, STUDENT_SENSITIVE_FIELDS);
    if (!contact) shown = withoutContact(shown);
    return shown;
  },

  CONTACT_FIELDS
};
