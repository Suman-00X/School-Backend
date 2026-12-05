import { ROLE_GROUPS, ROLES } from "../../../../common/auth/roles.js";
import { conflict } from "../../../../common/http/errors.js";
import { z } from "../../../../common/validation/zod.js";
import { birthDate, date, email, optionalText, phone, text } from "../../../../common/validation/schemas.js";
import { accountService } from "../../../users/accounts/index.js";
import { staffService } from "../../../users/staff/index.js";
import { teacherService } from "../../../users/teachers/index.js";
import { EMPLOYMENT_TYPES, GENDERS } from "../../../users/shared/constants/user.constants.js";
import { sameName } from "./shared.js";

/* Teachers and staff with their role, department, joining date and contact (AUD-031).
   Accounts are created without invitations: the school sends them from the finished import
   when it chooses (POST /administration/imports/:id/invitations). Administrators are not
   imported: each is added by hand. An employee code from the file is kept (unique among
   teachers and staff); without one the code is generated. A person already in the school
   (same email, name and role) is skipped. */

/* Roles a file may give: teachers and every staff role but ADMIN */
export const IMPORTABLE_ROLES = [ROLES.TEACHER, ...ROLE_GROUPS.STAFF_ROLES.filter(role => role !== ROLES.ADMIN)];

/* "Hr Manager", "hr-manager" -> HR_MANAGER */
const role = () =>
  z
    .string()
    .trim()
    .toUpperCase()
    .transform(value => value.replace(/[\s-]+/g, "_"))
    .pipe(z.enum(IMPORTABLE_ROLES, { error: `must be one of ${IMPORTABLE_ROLES.join(", ")}` }));

const FIELDS = [
  { field: "firstName", label: "First name", required: true, synonyms: ["first name", "given name", "name"] },
  { field: "lastName", label: "Last name", required: true, synonyms: ["last name", "surname", "family name"] },
  { field: "email", label: "Email", required: true, synonyms: ["email", "e-mail", "email address", "mail id"] },
  { field: "phone", label: "Phone", synonyms: ["phone", "mobile", "contact number", "mobile number"] },
  {
    field: "role",
    label: "Role",
    required: true,
    synonyms: ["role", "user role", "type", "staff type"],
    hint: IMPORTABLE_ROLES.join(", ")
  },
  {
    field: "employeeCode",
    label: "Employee code",
    synonyms: ["employee code", "employee id", "emp code", "emp id", "staff id"],
    hint: "Kept as the employee code; empty: generated"
  },
  { field: "department", label: "Department", synonyms: ["department", "dept"] },
  { field: "designation", label: "Designation", synonyms: ["designation", "title", "post", "position"] },
  { field: "qualification", label: "Qualification", synonyms: ["qualification", "qualifications", "degree"] },
  {
    field: "joiningDate",
    label: "Joining date",
    synonyms: ["joining date", "date of joining", "doj", "start date"]
  },
  {
    field: "employmentType",
    label: "Employment type",
    synonyms: ["employment type", "employment"],
    hint: EMPLOYMENT_TYPES.join(", ")
  },
  { field: "gender", label: "Gender", synonyms: ["gender", "sex"] },
  { field: "dob", label: "Date of birth", synonyms: ["dob", "date of birth", "birth date"] }
];

export const staffRowSchema = z.object({
  firstName: text(100),
  lastName: text(100),
  email: email(),
  phone: phone().optional(),
  role: role(),
  employeeCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(30)
    .regex(/^[A-Z0-9][A-Z0-9/._-]*$/, "may hold letters, digits and / . _ - only")
    .optional(),
  department: optionalText(100),
  designation: optionalText(100),
  qualification: optionalText(255),
  joiningDate: date().optional(),
  employmentType: z
    .string()
    .trim()
    .toUpperCase()
    .transform(value => value.replace(/[\s-]+/g, "_"))
    .pipe(z.enum(EMPLOYMENT_TYPES))
    .optional(),
  gender: z.string().trim().toUpperCase().pipe(z.enum(GENDERS)).optional(),
  dob: birthDate().optional()
});

export const staffImport = {
  type: "STAFF",
  slug: "staff",
  label: "Teachers and staff",
  description: "Teachers and non-teaching staff with their role, department, joining date and contact",
  permission: "staff",
  fields: () => FIELDS,
  template: [
    ["firstName", () => "Kavita"],
    ["lastName", () => "Menon"],
    ["email", () => "kavita.menon@example.com"],
    ["phone", () => "+91 98450 12345"],
    ["role", () => "TEACHER"],
    ["employeeCode", () => "EMP-0042"],
    ["department", () => "Science"],
    ["designation", () => "PGT Physics"],
    ["qualification", () => "M.Sc., B.Ed."],
    ["joiningDate", today => `${Number(today.slice(0, 4)) - 3}-06-01`],
    ["employmentType", () => "FULL_TIME"],
    ["gender", () => "FEMALE"],
    ["dob", today => `${Number(today.slice(0, 4)) - 35}-02-17`]
  ],
  uploadOptions: z.object({}),
  resolveOptions: async () => ({}),
  rowSchema: () => staffRowSchema,

  load: async (ctx, _options, rows) => {
    const codes = [...new Set(rows.map(r => r.employeeCode).filter(Boolean))];
    const [accounts, teacherCodes, staffCodes] = await Promise.all([
      accountService.findByEmails(
        ctx,
        rows.map(r => r.email)
      ),
      teacherService.findByCodes(ctx, codes),
      staffService.findByCodes(ctx, codes)
    ]);
    return {
      accountsByEmail: new Map(accounts.map(a => [a.email, a])),
      codesHeld: new Map([...teacherCodes, ...staffCodes].map(p => [p.code, p.userId])),
      fileEmails: new Map(),
      fileCodes: new Map()
    };
  },

  check: (ctx, row, context, _options, { rowNumber }) => {
    const account = context.accountsByEmail.get(row.email);
    if (account) {
      if (account.role === row.role && sameName(account, row))
        return { action: "SKIP", message: "Already in the school: skipped" };
      throw conflict("An account with this email already exists");
    }
    const above = context.fileEmails.get(row.email);
    if (above) {
      if (sameName(above.row, row)) return { action: "SKIP", message: `Repeats row ${above.rowNumber}: skipped` };
      throw conflict(`An account with this email already exists (row ${above.rowNumber} of this file)`);
    }
    if (row.employeeCode) {
      if (context.codesHeld.has(row.employeeCode))
        throw conflict(`Employee code ${row.employeeCode} is already held by someone else`);
      const codeAbove = context.fileCodes.get(row.employeeCode);
      if (codeAbove) throw conflict(`Employee code ${row.employeeCode} is also on row ${codeAbove} of this file`);
      context.fileCodes.set(row.employeeCode, rowNumber);
    }
    context.fileEmails.set(row.email, { rowNumber, row });
    return { action: "CREATE" };
  },

  apply: async (ctx, row, _plan, context) => {
    const user = {
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      phone: row.phone,
      gender: row.gender,
      dob: row.dob
    };
    const employment = {
      qualification: row.qualification,
      joiningDate: row.joiningDate,
      employmentType: row.employmentType,
      department: row.department,
      designation: row.designation
    };
    const options = { code: row.employeeCode };
    const created =
      row.role === ROLES.TEACHER
        ? await teacherService.create(ctx, { user, profile: employment }, options)
        : await staffService.create(ctx, { role: row.role, user, profile: employment }, options);
    context.accountsByEmail.set(row.email, { ...user, id: created.userId, role: row.role });
    return { userId: created.userId };
  },

  finish: async (_ctx, _options, _context, applied) => {
    const byRole = {};
    for (const { row } of applied) byRole[row.role] = (byRole[row.role] ?? 0) + 1;
    return { accountsByRole: byRole, invitationsPending: applied.length };
  }
};
