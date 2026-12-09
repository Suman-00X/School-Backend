/* Government exports: pure field rules (portal date and phone formats, UDISE+ codes, what
   each file needs from a student) and small column helpers */
import { CLASS_LEVELS } from "../../../academics/shared/index.js";
import {
  LANGUAGE_CODES,
  MINORITY_GROUP,
  MINORITY_NOT_APPLICABLE,
  PREVIOUS_YEAR_SAME_SCHOOL,
  SOCIAL_CATEGORY,
  UDISE_GRADE,
  UDISE_MINORITY_GROUP,
  UDISE_SOCIAL_CATEGORY
} from "../constants/governmentExport.constants.js";
import { phoneDigits } from "../../../../common/messaging/phone.js";

/* DD/MM/YYYY, as both portals take dates */
export const dmy = iso => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "");

/* The portals take a 10-digit mobile number: "+91 98800 01229" -> "9880001229" (others as digits) */
const tenDigits = phone => {
  const digits = phoneDigits(phone);
  return digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.replace(/^0(?=\d{10}$)/, "");
};
/* The family's distinct numbers: the mother's, father's, guardian's, then the student's */
export const mobilesOf = r => [
  ...new Set([r.motherPhone, r.fatherPhone, r.guardianPhone, r.studentPhone].map(tenDigits).filter(Boolean))
];
export const mobileOf = r => mobilesOf(r)[0] ?? "";

export const pincodeOf = r => String(r.address ?? "").match(/\b\d{6}\b(?!.*\b\d{6}\b)/s)?.[0] ?? "";

export const letters = text =>
  String(text ?? "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
const codeIn = (table, text) => table.find(entry => entry.match.test(letters(text)))?.code ?? null;

/* A stored code maps directly; older free text (before the coded lists, AUD-143) by pattern */
const own = (table, value) => (Object.hasOwn(table, value) ? table[value] : undefined);
export const isLegacyCategory = r => Boolean(r.category) && own(UDISE_SOCIAL_CATEGORY, r.category) === undefined;
export const isLegacyReligion = r => Boolean(r.religion) && own(UDISE_MINORITY_GROUP, r.religion) === undefined;
export const categoryCode = r =>
  r.category ? (own(UDISE_SOCIAL_CATEGORY, r.category) ?? codeIn(SOCIAL_CATEGORY, r.category)) : null;
export const minorityCode = r =>
  r.religion
    ? (own(UDISE_MINORITY_GROUP, r.religion) ?? codeIn(MINORITY_GROUP, r.religion) ?? MINORITY_NOT_APPLICABLE)
    : null;

const LANGUAGE_BY_NAME = new Map(
  Object.entries(LANGUAGE_CODES).flatMap(([code, names]) => names.map(name => [letters(name), code.padStart(2, "0")]))
);
export const motherTongueCode = r => (r.motherTongue ? (LANGUAGE_BY_NAME.get(letters(r.motherTongue)) ?? null) : null);

export const gradeOf = (level, className) => UDISE_GRADE[level] ?? className ?? "";
/* The class below a level (a promoted student new to the system studied there last year) */
const levelBelow = level => CLASS_LEVELS[CLASS_LEVELS.findIndex(l => l.level === level) - 1]?.level ?? null;

/* 4.2.5: from last year's enrolment here, else from how the student came into this class */
export const previousYear = r => {
  if (r.previousLevel || r.previousClassName)
    return { status: PREVIOUS_YEAR_SAME_SCHOOL, grade: gradeOf(r.previousLevel, r.previousClassName) };
  if (r.admissionType === "REPEAT")
    return { status: PREVIOUS_YEAR_SAME_SCHOOL, grade: gradeOf(r.classLevel, r.className) };
  if (r.admissionType === "PROMOTED")
    return { status: PREVIOUS_YEAR_SAME_SCHOOL, grade: UDISE_GRADE[levelBelow(r.classLevel)] ?? "" };
  return { status: "", grade: "" };
};

/* What each file needs from a student, and how to tell it is missing */
export const CHECKS = {
  dob: { label: "Date of birth", missing: r => !r.dob },
  gender: { label: "Gender", missing: r => !r.gender },
  motherName: { label: "Mother's name", missing: r => !r.motherName },
  fatherName: { label: "Father's name", missing: r => !r.fatherName && !r.guardianName },
  mobile: { label: "Mobile number", missing: r => !mobileOf(r) },
  pen: { label: "PEN", missing: r => !r.pen },
  apaarConsent: { label: "APAAR consent", missing: r => !r.apaarId && r.apaarConsent !== "GIVEN" },
  apaarId: { label: "APAAR id", missing: r => !r.apaarId }
};
/* APAAR: PEN is mandatory, as the id is generated against it */
const NEEDS = {
  udise: ["dob", "gender", "motherName", "fatherName", "mobile"],
  apaar: ["pen", "dob", "gender", "motherName", "fatherName", "mobile", "apaarConsent"]
};

/* The parents' APAAR decision (privacy consents: the latest record, or the old consent date) */
export const REFUSAL = { REFUSED: "Consent refused", WITHDRAWN: "Consent withdrawn" };
export const apaarStatus = r =>
  REFUSAL[r.apaarConsent] ??
  (r.apaarId ? "APAAR id generated" : r.apaarConsent === "GIVEN" ? "Consent given, id pending" : "Consent pending");

export const missingOf = (r, kind) => NEEDS[kind].filter(key => CHECKS[key].missing(r)).map(key => CHECKS[key].label);

/* Values the school holds that have no code in the format, to pick on the portal */
export const uncoded = r =>
  [
    r.category && !categoryCode(r) && `Social category "${r.category}" has no UDISE+ code`,
    isLegacyCategory(r) &&
      categoryCode(r) &&
      `Social category "${r.category}" is old free text, read as code ${categoryCode(r)}: pick it from the list on the student's profile`,
    isLegacyReligion(r) &&
      `Religion "${r.religion}" is old free text, read as minority group ${minorityCode(r)}: pick it from the list on the student's profile`,
    r.motherTongue && !motherTongueCode(r) && `Mother tongue "${r.motherTongue}" has no UDISE+ code`
  ].filter(Boolean);

export const scopeName = rows =>
  rows[0] && rows.every(r => r.sectionId === rows[0].sectionId) ? `${rows[0].className}-${rows[0].sectionName}` : null;

/* A column of the format the school system has no data for */
export const blank = header => ({ key: header, header, value: () => "" });
