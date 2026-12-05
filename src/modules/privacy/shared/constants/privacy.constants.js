/* The privacy module: how long each kind of data is kept, consent, notices, erasure.
   Every period here is a default a school may change within the bounds (privacy settings).
   The periods are product defaults, not legal advice: confirm with counsel (DECISIONS.md
   AR-C2B-2). */

const YEAR = 365;

/* Retention schedule: data class -> what is removed, after how many days, and the bounds a
   school may set. `fixed`: enforced elsewhere, shown for completeness, not configurable. */
export const RETENTION_CLASSES = {
  sessions: {
    label: "Signed-out and expired sessions",
    description: "Devices that signed out or whose session expired (IP address and browser), counted from that moment",
    defaultDays: 90,
    min: 7,
    max: 2 * YEAR
  },
  authTokens: {
    label: "Used and expired sign-in links",
    description: "Invitation and password-reset links once used or expired",
    defaultDays: 30,
    min: 1,
    max: YEAR
  },
  notifications: {
    label: "Read notifications",
    description: "In-app notifications (and their SMS and email delivery records) after they were read",
    defaultDays: YEAR,
    min: 30,
    max: 5 * YEAR
  },
  helpdeskTickets: {
    label: "Closed helpdesk tickets",
    description: "Closed and withdrawn tickets with their replies, timeline and attachments, counted from closing",
    defaultDays: 3 * YEAR,
    min: 90,
    max: 10 * YEAR
  },
  imports: {
    label: "Finished imports",
    description:
      "The record of a finished bulk import (counts and row errors; the uploaded file is deleted when it finishes)",
    defaultDays: 30,
    min: 1,
    max: YEAR
  },
  auditLog: {
    label: "Audit trail",
    description: "Who changed what (field names, no personal values), counted from the change",
    defaultDays: 2 * YEAR,
    min: YEAR,
    max: 10 * YEAR
  },
  leaversOptionalData: {
    label: "Optional data of students who left",
    description:
      "Blood group, mother tongue, notes, photographs and medical or other non-statutory documents, behaviour records and leave requests of a student with no current enrolment, counted from leaving",
    defaultDays: 3 * YEAR,
    min: 30,
    max: 15 * YEAR
  },
  leaverIdentityDocuments: {
    label: "Identity documents of students who left",
    description:
      "Uploaded identity documents and address proofs of a student with no current enrolment, counted from leaving (birth and transfer certificates stay)",
    defaultDays: YEAR,
    min: 30,
    max: 15 * YEAR
  },
  /* AUD-038: the evidence of what parents agreed to is needed while the child is at the school
     and for a while after (a complaint, an inspection); then it goes. A deleted school's
     consent records go with its databases. */
  consentRecords: {
    label: "Consent records of students who left",
    description:
      "Every consent a parent gave, refused or withdrew for a student with no current enrolment (the evidence of what they agreed to), counted from leaving",
    defaultDays: 3 * YEAR,
    min: YEAR,
    max: 10 * YEAR
  },
  statutoryStudentRecords: {
    label: "Admission register entries of erased students",
    description:
      "What an erased student's admission register entry needs (name, date of birth, parents, admission, classes, leaving, certificates issued), kept encrypted and readable by administrators only. 100 years by default: many State rules keep the register permanently",
    defaultDays: 100 * YEAR,
    min: YEAR,
    max: 100 * YEAR
  },
  statutoryEmployeeRecords: {
    label: "Employment records of erased staff",
    description:
      "What an erased employee's service record needs (name, code, role, designation, joining), kept encrypted and readable by administrators only; payslips stay as issued",
    defaultDays: 8 * YEAR,
    min: YEAR,
    max: 100 * YEAR
  },
  idempotencyKeys: {
    label: "Repeat-protection keys",
    description: "Keys that stop a payment being recorded twice; removed when they expire, every night",
    defaultDays: 1,
    fixed: true
  }
};

export const RETENTION_CLASS_KEYS = Object.keys(RETENTION_CLASSES);
export const CONFIGURABLE_RETENTION_KEYS = RETENTION_CLASS_KEYS.filter(key => !RETENTION_CLASSES[key].fixed);

/* Who can be erased, why, and what is kept of them */
export const ERASURE_SUBJECT_TYPES = ["STUDENT", "PARENT", "TEACHER", "STAFF"];
export const ERASURE_REASONS = [
  "DATA_PRINCIPAL_REQUEST",
  "CONSENT_WITHDRAWN",
  "PURPOSE_SERVED",
  "SCHOOL_POLICY",
  "OTHER"
];
export const ERASURE_STATUSES = ["COMPLETED", "PARTIAL"];
export const STATUTORY_RECORD_KINDS = ["ADMISSION_REGISTER", "EMPLOYMENT_RECORD"];
/* Which retention class holds each kind */
export const STATUTORY_RETENTION = {
  ADMISSION_REGISTER: "statutoryStudentRecords",
  EMPLOYMENT_RECORD: "statutoryEmployeeRecords"
};
/* What an erased person is called from then on: "Erased student STU26-1-000007" */
export const ERASED_FIRST_NAME = "Erased";
export const ERASED_TEXT = "[erased]";

/* Consent (AUD-034): per child, per purpose, given or refused by a parent; withdrawn later.
   Records are append-only; the latest record of a purpose is its status. */
export const CONSENT_PURPOSES = [
  "CORE_EDUCATION",
  "PHOTO_INTERNAL",
  "PHOTO_PUBLICITY",
  "MESSAGES_SMS",
  "MESSAGES_WHATSAPP",
  "MESSAGES_EMAIL",
  "GOV_UDISE",
  "GOV_APAAR",
  "STUDENT_LOGIN"
];
export const CONSENT_PURPOSE_LABELS = {
  CORE_EDUCATION: "Processing the child's data for admission and schooling",
  PHOTO_INTERNAL: "Photographs for school records and ID cards",
  PHOTO_PUBLICITY: "Photographs in school publicity (website, social media, prospectus)",
  MESSAGES_SMS: "Messages by SMS",
  MESSAGES_WHATSAPP: "Messages by WhatsApp",
  MESSAGES_EMAIL: "Messages by email",
  GOV_UDISE: "Sharing with UDISE+ (government school data)",
  GOV_APAAR: "APAAR id (One Nation One Student ID)",
  STUDENT_LOGIN: "The child's own sign-in to the student portal"
};
/* Parents change these themselves in the portal; core processing goes through the school */
export const PARENT_CHANGEABLE_PURPOSES = CONSENT_PURPOSES.filter(purpose => purpose !== "CORE_EDUCATION");
export const CONSENT_STATUSES = ["GIVEN", "REFUSED", "WITHDRAWN"];
/* How it was given: the admission form, a signed paper form, the parent in the portal, the
   office on the parent's word, a bulk import, or the old APAAR consent date */
export const CONSENT_CHANNELS = ["ADMISSION_FORM", "PAPER_FORM", "PORTAL", "OFFICE", "IMPORT", "LEGACY_DATE"];
/* Notification channel -> the consent that governs it (only an explicit refusal or withdrawal
   stops a message; no record = the school's operational messages go out) */
export const MESSAGE_CONSENT = { SMS: "MESSAGES_SMS", EMAIL: "MESSAGES_EMAIL", WHATSAPP: "MESSAGES_WHATSAPP" };

export const NOTICE_STATUSES = ["DRAFT", "PUBLISHED"];

/* Data-principal requests (AUD-122) go to the helpdesk, in this category (created on first use) */
export const PRIVACY_CATEGORY = {
  name: "Privacy and data",
  description:
    "See, correct or erase the personal data the school holds, consents, and complaints about how it is used",
  raiserGroups: ["PARENT", "STUDENT", "TEACHER", "STAFF"]
};
export const PRIVACY_REQUEST_TYPES = {
  CORRECTION: { label: "correction", ticketType: "REQUEST" },
  ACCESS: { label: "a copy or an explanation of the data held", ticketType: "REQUEST" },
  ERASURE: { label: "erasure", ticketType: "REQUEST" },
  GRIEVANCE: { label: "complaint", ticketType: "GRIEVANCE" }
};
export const DEFAULT_RESPONSE_DAYS = 30;

/* Who receives a child's data outside the school, for the data-principal's summary (DPDP s. 11) */
export const RECIPIENTS = [
  "Government portals the school reports to: UDISE+ (school data) and APAAR (with the parents' consent), when the school exports them",
  "The company that runs this app for the school, and its hosting providers (databases and file storage)",
  "The email and SMS providers that deliver the school's messages",
  "The payment gateway, when fees are paid online (amount, invoice and the payer's details entered at checkout)"
];

/* How a purge was started */
export const PURGE_TRIGGERS = ["SCHEDULE", "MANUAL"];

/* The setting that lets the data-lifecycle code (erasure, purges) change rows of archived
   academic years, which are otherwise read-only (migration: assert_academic_year_writable) */
export const LIFECYCLE_SETTING = "app.privacy_lifecycle";
