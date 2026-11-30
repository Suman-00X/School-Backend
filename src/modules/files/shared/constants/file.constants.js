/* What a file belongs to, and what kind of file it is */
export const OWNER_TYPES = [
  "TENANT",
  "STUDENT",
  "STAFF",
  "HOMEWORK",
  "SUBMISSION",
  "ANNOUNCEMENT",
  "GENERAL",
  /* Helpdesk: a raiser's files on their ticket, and files on a reply */
  "HELPDESK_TICKET",
  "HELPDESK_MESSAGE"
];
/* Owners managed through /api/v1/files. Files of other owners (homework, submissions,
   the school logo) are reached only through their module, which applies its own access rules. */
export const DIRECT_OWNER_TYPES = ["STUDENT", "STAFF", "GENERAL"];

export const FILE_CATEGORIES = ["LOGO", "PHOTO", "DOCUMENT", "ATTACHMENT"];

/* What a student's or staff member's file is (AUD-067). restricted: identity, address, birth
   and medical papers are seen by the office and management only (files.documents.readRestricted),
   never by module managers. aadhaarWarning: the uploader confirms any Aadhaar copy in it is
   masked (D-82: Aadhaar is never stored). retention: the retention class that removes it once
   the student has left (privacy); STATUTORY ones stay until the person is erased. */
export const DOCUMENT_TYPES = {
  BIRTH_CERTIFICATE: { label: "Birth certificate", restricted: true, retention: "STATUTORY" },
  TRANSFER_CERTIFICATE: { label: "Transfer certificate", restricted: false, retention: "STATUTORY" },
  ADDRESS_PROOF: {
    label: "Address proof",
    restricted: true,
    aadhaarWarning: true,
    retention: "leaverIdentityDocuments"
  },
  IDENTITY_DOCUMENT: {
    label: "Identity document",
    restricted: true,
    aadhaarWarning: true,
    retention: "leaverIdentityDocuments"
  },
  PHOTOGRAPH: { label: "Photograph", restricted: false, retention: "leaversOptionalData" },
  MEDICAL: { label: "Medical record", restricted: true, retention: "leaversOptionalData" },
  QUALIFICATION: { label: "Qualification certificate", restricted: false, retention: "STATUTORY" },
  OTHER: { label: "Other", restricted: false, retention: "leaversOptionalData" }
};
export const DOCUMENT_TYPE_KEYS = Object.keys(DOCUMENT_TYPES);
export const RESTRICTED_DOCUMENT_TYPES = DOCUMENT_TYPE_KEYS.filter(key => DOCUMENT_TYPES[key].restricted);
export const documentTypesKeptFor = retention =>
  DOCUMENT_TYPE_KEYS.filter(key => DOCUMENT_TYPES[key].retention === retention);

export const AADHAAR_GUIDANCE =
  "Do not upload an Aadhaar card unless it is masked: only the last 4 digits of the Aadhaar number may be visible (a masked Aadhaar from UIDAI, or the first 8 digits covered). This school app never stores Aadhaar numbers.";

const IMAGES = ["image/jpeg", "image/png", "image/webp"];
const OFFICE = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv"
];

/* Allowed content types and size per category */
export const CATEGORY_RULES = {
  LOGO: { types: IMAGES, maxBytes: 2 * 1024 * 1024 },
  PHOTO: { types: IMAGES, maxBytes: 5 * 1024 * 1024 },
  DOCUMENT: { types: [...OFFICE, ...IMAGES], maxBytes: 10 * 1024 * 1024 },
  ATTACHMENT: { types: [...OFFICE, ...IMAGES], maxBytes: 10 * 1024 * 1024 }
};

export const ANY_ALLOWED_TYPE = [...new Set(Object.values(CATEGORY_RULES).flatMap(rule => rule.types))];

/* Signed download links live this long: enough to start the download, short enough that a
   copied link is of little use (it needs no token). Was 15 minutes (AR-C2A-2). */
export const DOWNLOAD_URL_SECONDS = 5 * 60;
