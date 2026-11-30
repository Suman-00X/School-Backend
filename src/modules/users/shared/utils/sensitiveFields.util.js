import { decryptField, encryptField } from "../../../../common/crypto/fieldEncryption.js";
import { keyedDigest } from "../../../../common/crypto/integrity.js";

/* Field-level encryption of the high-risk values of people (AUD-065): government ids (PEN,
   APAAR id), social category and religion of a student, a parent's annual income. Stored as
   "enc:v1:…" (common/crypto); PEN and APAAR id also as a keyed digest, so they stay unique
   per school without being readable. Undefined (not being changed) passes through; null
   clears the value and its digest. */

const STUDENT_ENCRYPTED = ["pen", "apaarId", "category", "religion"];
const STUDENT_DIGESTS = { pen: "penDigest", apaarId: "apaarIdDigest" };

/* "29 1234 5678 9" and "29123456789" are the same id */
const normalisedId = value => String(value).replace(/\s+/g, "");
export const identifierDigest = (field, value) =>
  value === null || value === undefined ? null : keyedDigest(`student-${field}`, normalisedId(value));

export const sealStudent = values => {
  if (!values) return values;
  const out = { ...values };
  for (const field of STUDENT_ENCRYPTED) {
    if (out[field] === undefined) continue;
    out[field] = out[field] === null ? null : encryptField(out[field]);
  }
  for (const [field, digest] of Object.entries(STUDENT_DIGESTS)) {
    if (values[field] !== undefined) out[digest] = identifierDigest(field, values[field]);
  }
  return out;
};

/* A stored row (or any object with these columns) -> plain values; digests never leave */
export const openStudent = row => {
  if (!row) return row;
  const { penDigest: _pen, apaarIdDigest: _apaar, ...rest } = row;
  for (const field of STUDENT_ENCRYPTED) if (field in rest) rest[field] = decryptField(rest[field]);
  return rest;
};

/* Annual income moves to annual_income_encrypted (text); the numeric column is no longer
   written and is read only for rows the backfill has not reached */
export const sealParent = values => {
  if (!values || values.annualIncome === undefined) return values;
  const { annualIncome, ...rest } = values;
  return {
    ...rest,
    annualIncome: null,
    annualIncomeEncrypted: annualIncome === null ? null : encryptField(Number(annualIncome).toFixed(2))
  };
};

export const openParent = row => {
  if (!row) return row;
  const { annualIncomeEncrypted, ...rest } = row;
  if ("annualIncome" in rest || annualIncomeEncrypted !== undefined)
    rest.annualIncome = annualIncomeEncrypted ? decryptField(annualIncomeEncrypted) : (rest.annualIncome ?? null);
  return rest;
};
