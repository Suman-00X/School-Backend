import { ROLES } from "../../../../common/auth/roles.js";
import { conflict, unprocessable } from "../../../../common/http/errors.js";
import { z } from "../../../../common/validation/zod.js";
import { birthDate, date, email, id, optionalText, phone, text } from "../../../../common/validation/schemas.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { levelFromName } from "../../../academics/classes/index.js";
import { admissionNumbers } from "../../../academics/enrollments/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { accountService, phoneKey } from "../../../users/accounts/index.js";
import { parentService } from "../../../users/parents/index.js";
import { admissionService } from "../../../users/admissions/index.js";
import { coded, studentService } from "../../../users/students/index.js";
import { GENDERS, PARENT_RELATIONS, RELIGIONS, SOCIAL_CATEGORIES } from "../../../users/shared/index.js";
import { flag, sameName } from "./shared.js";

/* Students with their parents and sections (AUD-031). The admission number is generated
   (D-74) unless the upload keeps the school's old numbers (keepAdmissionNumbers): then the
   column is a field, each number is checked unique, and the school's series carries on after
   the highest one (enrollment policy CONTINUOUS). Email is optional for students and parents
   (AUD-013). Parents are found by email, else by phone, else created (a new parent needs an
   email or a phone, names and relation). A student already in the school (same email and
   name, or the same kept admission number and name) is skipped. Like the admission form
   (AUD-136), a row names a parent or says in noGuardianReason why there is none. Category and
   religion take the code or the label of their lists (AUD-143). */

const relation = () => z.string().trim().toUpperCase().pipe(z.enum(PARENT_RELATIONS));

const PARENT_SYNONYMS = {
  FirstName: [
    "guardian first name",
    "father first name",
    "mother first name",
    "fathers first name",
    "mothers first name"
  ],
  LastName: ["guardian last name", "father last name", "mother last name", "fathers last name", "mothers last name"],
  Email: ["guardian email", "father email", "mother email", "fathers email", "mothers email", "parent e-mail"],
  Phone: ["guardian phone", "father phone", "mother phone", "fathers phone", "mothers phone", "parent mobile"],
  Relation: ["relation", "relationship", "guardian relation"]
};

const parentFields = (prefix, label, synonyms) => [
  { field: `${prefix}FirstName`, label: `${label} first name`, synonyms: synonyms.FirstName },
  { field: `${prefix}LastName`, label: `${label} last name`, synonyms: synonyms.LastName },
  { field: `${prefix}Email`, label: `${label} email`, synonyms: synonyms.Email },
  {
    field: `${prefix}Phone`,
    label: `${label} phone`,
    synonyms: synonyms.Phone,
    hint: "Links an existing parent with this number when there is no email; else a new parent gets it"
  },
  { field: `${prefix}Relation`, label: `${label} relation`, synonyms: synonyms.Relation }
];

const FIELDS = [
  {
    field: "firstName",
    label: "First name",
    required: true,
    synonyms: ["first name", "student first name", "given name", "forename", "name"]
  },
  {
    field: "middleName",
    label: "Middle name",
    synonyms: ["middle name", "student middle name", "second name"]
  },
  {
    field: "lastName",
    label: "Last name",
    required: true,
    synonyms: ["last name", "student last name", "surname", "family name"]
  },
  {
    field: "email",
    label: "Email",
    /* Optional (AUD-013): a student without one gets a first sign-in slip, or none */
    required: false,
    synonyms: ["email", "e-mail", "student email", "email address", "mail id"]
  },
  {
    field: "phone",
    label: "Phone",
    synonyms: ["phone", "mobile", "student phone", "contact number", "mobile number"]
  },
  { field: "gender", label: "Gender", synonyms: ["gender", "sex"] },
  { field: "dob", label: "Date of birth", synonyms: ["dob", "date of birth", "birth date", "birthday"] },
  {
    field: "admissionDate",
    label: "Admission date",
    synonyms: ["admission date", "date of admission", "joining date"]
  },
  {
    field: "admissionNumber",
    label: "Admission number",
    legacyOnly: true,
    synonyms: ["admission number", "admission no", "adm no", "admn no", "sr no", "scholar number", "register number"],
    hint: "Kept as the student's admission number; empty: the next number of the school's series"
  },
  /* Government ids (D-82), kept on the student profile */
  { field: "pen", label: "PEN", synonyms: ["pen", "pen number", "permanent education number", "udise pen"] },
  { field: "apaarId", label: "APAAR ID", synonyms: ["apaar", "apaar id", "apaar number", "abc id"] },
  {
    field: "category",
    label: "Category",
    synonyms: ["category", "social category", "caste category"],
    hint: `One of ${Object.values(SOCIAL_CATEGORIES).join(", ")}`
  },
  {
    field: "religion",
    label: "Religion",
    synonyms: ["religion"],
    hint: `One of ${Object.values(RELIGIONS).join(", ")}`
  },
  { field: "className", label: "Class", required: true, synonyms: ["class", "class name", "grade", "standard", "std"] },
  {
    field: "sectionName",
    label: "Section",
    required: true,
    synonyms: ["section", "section name", "division", "div"]
  },
  {
    field: "rollNumber",
    label: "Roll number",
    synonyms: ["roll number", "roll no", "roll"],
    hint: "Empty: the next free roll number of the section"
  },
  ...parentFields("parent", "Parent", {
    FirstName: ["parent first name", ...PARENT_SYNONYMS.FirstName],
    LastName: ["parent last name", ...PARENT_SYNONYMS.LastName],
    Email: ["parent email", ...PARENT_SYNONYMS.Email],
    Phone: ["parent phone", ...PARENT_SYNONYMS.Phone],
    Relation: ["parent relation", ...PARENT_SYNONYMS.Relation]
  }),
  ...parentFields("parent2", "Second parent", {
    FirstName: ["second parent first name", "parent 2 first name", "guardian 2 first name"],
    LastName: ["second parent last name", "parent 2 last name", "guardian 2 last name"],
    Email: ["second parent email", "parent 2 email", "guardian 2 email"],
    Phone: ["second parent phone", "parent 2 phone", "guardian 2 phone", "parent 2 mobile"],
    Relation: ["second parent relation", "parent 2 relation", "guardian 2 relation"]
  }),
  {
    field: "noGuardianReason",
    label: "Why no parent or guardian",
    synonyms: ["no guardian reason", "no parent reason", "why no guardian", "why no parent", "reason no guardian"],
    hint: "Needed when the row names no parent: why there is none. Leave empty when it names one"
  }
];

/* The row names a parent (an email or a phone, first or second) */
const namesParent = row => Boolean(row.parentEmail || row.parentPhone || row.parent2Email || row.parent2Phone);

/* A parent linked by phone alone still needs the relation (every link has one) */
const relationForPhone = prefix => row => !row[`${prefix}Phone`] || row[`${prefix}Email`] || row[`${prefix}Relation`];
/* A parent who may be created (an email, or a phone that matches no parent) needs names and relation */
const newParentNamed = (row, prefix) =>
  Boolean(row[`${prefix}Relation`] && row[`${prefix}FirstName`] && row[`${prefix}LastName`]);

/* One CSV row (camel-cased headers: "First Name" -> firstName) */
export const studentRowSchema = z
  .object({
    firstName: text(100),
    middleName: optionalText(100),
    lastName: text(100),
    /* Optional (AUD-013): a student needs no email */
    email: email().optional(),
    phone: phone().optional(),
    gender: z.string().trim().toUpperCase().pipe(z.enum(GENDERS)).optional(),
    dob: birthDate().optional(),
    admissionDate: date().optional(),
    /* The school's old number ("2019/0457"), kept as written in capitals */
    admissionNumber: z
      .string()
      .trim()
      .toUpperCase()
      .max(30)
      .regex(/^[A-Z0-9][A-Z0-9/._-]*$/, "may hold letters, digits and / . _ - only")
      .optional(),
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
    category: coded(SOCIAL_CATEGORIES),
    religion: coded(RELIGIONS),
    className: text(50),
    sectionName: z.string().trim().toUpperCase().min(1).max(5),
    rollNumber: z
      .string()
      .trim()
      .max(10)
      .regex(/^[A-Za-z0-9-]+$/, "may hold letters, digits and - only")
      .optional(),
    parentFirstName: optionalText(100),
    parentLastName: optionalText(100),
    parentEmail: email().optional(),
    parentPhone: phone().optional(),
    parentRelation: relation().optional(),
    parent2FirstName: optionalText(100),
    parent2LastName: optionalText(100),
    parent2Email: email().optional(),
    parent2Phone: phone().optional(),
    parent2Relation: relation().optional(),
    noGuardianReason: optionalText(500)
  })
  /* AUD-136, as on the admission form */
  .refine(row => namesParent(row) || row.noGuardianReason, {
    path: ["noGuardianReason"],
    message: "is required when the row names no parent: give a parent's email or phone, or say why there is none"
  })
  .refine(row => !(namesParent(row) && row.noGuardianReason), {
    path: ["noGuardianReason"],
    message: "must be empty when the row names a parent"
  })
  .refine(row => !row.parentEmail || newParentNamed(row, "parent"), {
    path: ["parentEmail"],
    message: "needs parentFirstName, parentLastName and parentRelation"
  })
  .refine(row => !row.parent2Email || newParentNamed(row, "parent2"), {
    path: ["parent2Email"],
    message: "needs parent2FirstName, parent2LastName and parent2Relation"
  })
  .refine(relationForPhone("parent"), { path: ["parentRelation"], message: "is required with parentPhone" })
  .refine(relationForPhone("parent2"), { path: ["parent2Relation"], message: "is required with parent2Phone" });

/* A section by class and name. Classes match by level, so "Grade 1", "class-1" and
   "Class 1" in a file all find Class 1; a class without a level matches by name. */
const classKey = className => levelFromName(className) ?? className.trim().replace(/\s+/g, " ").toLowerCase();
const sectionKey = section => `${section.class.level ?? classKey(section.class.className)}|${section.sectionName}`;
const rowKey = ({ className, sectionName }) => `${classKey(className)}|${sectionName}`;

const parentsOf = row =>
  [
    { prefix: "parent", primary: true },
    { prefix: "parent2", primary: false }
  ]
    .map(({ prefix, primary }) => ({
      primary,
      firstName: row[`${prefix}FirstName`],
      lastName: row[`${prefix}LastName`],
      email: row[`${prefix}Email`],
      phone: row[`${prefix}Phone`],
      relation: row[`${prefix}Relation`]
    }))
    .filter(p => p.email || p.phone);

/* The parent a row names: an existing parent (by email, else by phone), one created by a row
   above, or a new one -> { parentId? , pending? (email or phone key of a row above), create? } */
const resolveParent = (context, parent) => {
  if (parent.email) {
    const account = context.accountsByEmail.get(parent.email);
    if (account) {
      const parentId = context.parentIdByUserId.get(account.id);
      if (!parentId) throw unprocessable("The parent email belongs to an account that is not a parent");
      return { parentId };
    }
    if (context.fileParents.has(parent.email)) return { pending: parent.email };
    return { create: true };
  }
  const key = phoneKey(parent.phone);
  const matches = key ? (context.parentsByPhone.get(key) ?? []) : [];
  if (matches.length > 1)
    throw unprocessable("The parent phone matches more than one parent; give the parent's email instead");
  if (matches.length === 1) return { parentId: matches[0] };
  if (key && context.fileParents.has(`phone:${key}`)) return { pending: `phone:${key}` };
  /* A parent without an email is created with the phone alone (AUD-013) */
  if (parent.firstName && parent.lastName && parent.relation) return { create: true };
  throw unprocessable("The parent phone matches no parent; give the parent's names (and email, if any) to create one");
};

export const studentsImport = {
  type: "STUDENTS",
  slug: "students",
  label: "Students",
  description: "Students with their class, section, roll number and up to two parents",
  permission: "students",
  optionsDescription: [
    { option: "academicYearId", label: "Academic year to admit into (default: the current year)" },
    {
      option: "keepAdmissionNumbers",
      label: "Keep the admission numbers from the file; new admissions continue after the highest one"
    }
  ],

  /* The admission-number column is a field only when the upload keeps old numbers */
  fields: (options = {}) => FIELDS.filter(f => !f.legacyOnly || options.keepAdmissionNumbers || options.all),

  /* The template's example: a Class 1 child (6 when a June-to-March year starts this calendar
     year: the admission age rule) admitted today; PEN, APAAR id and roll number left empty */
  template: [
    ["firstName", () => "Asha"],
    ["middleName", () => ""],
    ["lastName", () => "Rao"],
    ["email", () => "asha.rao@example.com"],
    ["phone", () => "+91 98765 43210"],
    ["gender", () => "FEMALE"],
    ["dob", today => `${Number(today.slice(0, 4)) - 6}-04-12`],
    ["admissionDate", today => today],
    ["admissionNumber", () => "2019/0457"],
    ["pen", () => ""],
    ["apaarId", () => ""],
    ["category", () => "General"],
    ["religion", () => "Hindu"],
    ["className", () => "Class 1"],
    ["sectionName", () => "A"],
    ["rollNumber", () => ""],
    ["parentFirstName", () => "Meera"],
    ["parentLastName", () => "Rao"],
    ["parentEmail", () => "meera.rao@example.com"],
    ["parentPhone", () => "+91 98765 43211"],
    ["parentRelation", () => "MOTHER"],
    ["parent2FirstName", () => ""],
    ["parent2LastName", () => ""],
    ["parent2Email", () => ""],
    ["parent2Phone", () => ""],
    ["parent2Relation", () => ""],
    ["noGuardianReason", () => ""]
  ],

  uploadOptions: z.object({
    academicYearId: id().optional(),
    keepAdmissionNumbers: flag().optional(),
    /* Off: keep the numbers but leave the school's series as it is */
    continueSeries: flag().optional()
  }),

  resolveOptions: async (ctx, { academicYearId, keepAdmissionNumbers = false, continueSeries = true }) => {
    const year = academicYearId
      ? await academicYearService.findById(ctx, academicYearId)
      : await academicYearService.findCurrent(ctx);
    if (!year)
      throw unprocessable("No academic year to admit students into. Set a current year or send academicYearId.");
    return { academicYearId: year.id, keepAdmissionNumbers, continueSeries: keepAdmissionNumbers && continueSeries };
  },

  rowSchema: () => studentRowSchema,

  load: async (ctx, options, rows) => {
    const sections = await sectionService.findAllInYear(ctx, options.academicYearId);
    const emails = rows.flatMap(r => [r.email, r.parentEmail, r.parent2Email]).filter(Boolean);
    const phones = rows.flatMap(r => [r.parentPhone, r.parent2Phone]).filter(Boolean);
    const [accounts, phoneParents, held] = await Promise.all([
      accountService.findByEmails(ctx, emails),
      accountService.findByPhones(ctx, phones, ROLES.PARENT),
      options.keepAdmissionNumbers
        ? studentService.findByAdmissionNumbers(ctx, [...new Set(rows.map(r => r.admissionNumber).filter(Boolean))])
        : []
    ]);
    const parentProfiles = await parentService.findByUserIds(ctx, [
      ...accounts.filter(a => a.role === ROLES.PARENT).map(a => a.id),
      ...phoneParents.map(a => a.id)
    ]);
    const parentIdByUserId = new Map(parentProfiles.map(p => [p.userId, p.id]));
    const parentsByPhone = new Map();
    for (const account of phoneParents) {
      const key = phoneKey(account.phone);
      const parentId = parentIdByUserId.get(account.id);
      if (parentId) parentsByPhone.set(key, [...(parentsByPhone.get(key) ?? []), parentId]);
    }
    return {
      sectionByKey: new Map(sections.map(s => [sectionKey(s), s])),
      accountsByEmail: new Map(accounts.map(a => [a.email, a])),
      parentIdByUserId,
      parentsByPhone,
      studentsByNumber: new Map(held.map(s => [s.admissionNumber, s])),
      /* Rows above: student emails and kept numbers -> { rowNumber, row }; parents they create */
      fileStudents: new Map(),
      fileNumbers: new Map(),
      fileParents: new Map(),
      keptNumbers: rows.map(r => r.admissionNumber).filter(Boolean)
    };
  },

  check: (ctx, row, context, options, { rowNumber }) => {
    const section = context.sectionByKey.get(rowKey(row));
    if (!section) throw unprocessable(`No section ${row.className}-${row.sectionName} in the academic year`);
    const number = options.keepAdmissionNumbers ? row.admissionNumber : undefined;

    /* No email (AUD-013): the kept admission number is what finds the student again */
    const account = row.email ? context.accountsByEmail.get(row.email) : null;
    if (account) {
      if (account.role === ROLES.STUDENT && sameName(account, row))
        return { action: "SKIP", message: "Already in the school: skipped" };
      throw conflict("An account with this email already exists");
    }
    const above = row.email ? context.fileStudents.get(row.email) : null;
    if (above) {
      if (sameName(above.row, row)) return { action: "SKIP", message: `Repeats row ${above.rowNumber}: skipped` };
      throw conflict(`An account with this email already exists (row ${above.rowNumber} of this file)`);
    }
    if (number) {
      const holder = context.studentsByNumber.get(number);
      if (holder && !row.email && holder.user && sameName(holder.user, row))
        return { action: "SKIP", message: "Already in the school: skipped" };
      if (holder) throw conflict(`Admission number ${number} is already held by another student`);
      const numberAbove = context.fileNumbers.get(number);
      if (numberAbove) throw conflict(`Admission number ${number} is also on row ${numberAbove} of this file`);
    }

    const parents = parentsOf(row).map(parent => ({ ...parent, ...resolveParent(context, parent) }));

    if (row.email) context.fileStudents.set(row.email, { rowNumber, row });
    if (number) context.fileNumbers.set(number, rowNumber);
    for (const parent of parents.filter(p => p.create)) {
      if (parent.email) context.fileParents.set(parent.email, null);
      const key = phoneKey(parent.phone);
      if (key) context.fileParents.set(`phone:${key}`, null);
    }
    return { action: "CREATE", section, parents, admissionNumber: number };
  },

  /* Before the first row (not on a dry run): the school's series moves past the highest kept
     number, so a row without a number takes the next one and never meets a kept one later */
  prepare: async (ctx, options, context) =>
    options.continueSeries && context.keptNumbers.length
      ? { admissionNumbers: await admissionNumbers.continueAfter(ctx, context.keptNumbers) }
      : undefined,

  apply: async (ctx, row, plan, context, options) => {
    const parentId = parent => parent.parentId ?? (parent.pending ? context.fileParents.get(parent.pending) : null);
    const student = await admissionService.admit(
      ctx,
      {
        user: {
          firstName: row.firstName,
          middleName: row.middleName,
          lastName: row.lastName,
          email: row.email,
          phone: row.phone,
          gender: row.gender,
          dob: row.dob
        },
        profile: {
          admissionDate: row.admissionDate,
          pen: row.pen,
          apaarId: row.apaarId,
          category: row.category,
          religion: row.religion
        },
        noGuardianReason: row.noGuardianReason,
        parents: plan.parents.map(parent =>
          parentId(parent)
            ? { parentId: parentId(parent), relation: parent.relation, isPrimaryContact: parent.primary }
            : {
                user: {
                  firstName: parent.firstName,
                  lastName: parent.lastName,
                  email: parent.email,
                  phone: parent.phone
                },
                profile: {},
                relation: parent.relation,
                isPrimaryContact: parent.primary
              }
        ),
        enrollment: {
          academicYearId: options.academicYearId,
          sectionId: plan.section.id,
          rollNumber: row.rollNumber,
          admissionType: "NEW"
        }
      },
      { source: "IMPORT", admissionNumber: plan.admissionNumber }
    );
    /* Rows below see what this one created */
    if (row.email) {
      context.accountsByEmail.set(row.email, {
        id: student.userId,
        role: ROLES.STUDENT,
        email: row.email,
        firstName: row.firstName,
        lastName: row.lastName
      });
    }
    plan.parents.forEach((parent, index) => {
      if (!parent.create) return;
      const id = student.parents[index]?.parentId;
      if (parent.email) context.fileParents.set(parent.email, id);
      const key = phoneKey(parent.phone);
      if (key) context.fileParents.set(`phone:${key}`, id);
    });
    return { userId: student.userId };
  }
};
