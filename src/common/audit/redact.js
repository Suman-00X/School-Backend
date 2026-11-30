/* What the audit trail keeps of a request body: every field name, and the value only where
   it says nothing personal (ids, statuses and other codes, amounts and counts, dates of
   events, yes/no flags). Names, contact details, free text (reasons, remarks, messages),
   government ids, categories, incomes and salaries become REDACTED. So an entry still tells
   who changed which fields of which record, and when, without being a second copy of the
   record (AUD-016, PRIV-003).

   An allow-list by key AND by value shape: a key that sounds harmless but carries free text
   ("status": "Moved because of her illness") is redacted too. */

export const REDACTED = "[redacted]";
export const PAYLOAD_POLICY = "fields-v1";

const MAX_ARRAY_ITEMS = 50;

/* Never kept, whatever the shape: secrets, government and bank ids, health and money of a person */
const DENIED = [
  /pass(word)?|secret|token|api[-_]?key|otp|pin$|cvv/i,
  /^(apaar|aadhaar|aadhar|pen$|pan|passport|licen[cs]e|driverLicen)/i,
  /bank|ifsc|account(number)?$|income|salary|basic$|dob$|birth|blood|religion|caste|mothertongue/i,
  /phone|mobile|email|address|name$|^name|remark|reason$|reasonCategory|note|comment|description|message|body|content|feedback/i,
  /^category$|consentOn$/i
];

/* uuid, ObjectId, a code like ADM26-0001 or rzp_test_Key1 */
const ID_VALUE = /^[\w.-]{1,64}$/;
const ID_KEY = /(^id|Id|Ids|^key)$/;

/* Enum-like values: PRESENT, BANK_TRANSFER, A+ excluded (blood group is denied by key) */
const CODE_VALUE = /^[A-Z][A-Z0-9_]{0,39}$/;
const CODE_KEYS = new Set([
  "status",
  "method",
  "mode",
  "role",
  "roles",
  "type",
  "kind",
  "priority",
  "severity",
  "purpose",
  "channel",
  "channels",
  "relation",
  "admissionType",
  "decision",
  "action",
  "scope",
  "visibility",
  "currency",
  "source",
  "event",
  "frequency",
  "audience",
  "raiserGroups",
  "permissions",
  "module",
  "plan",
  "planType",
  "documentType",
  "subjectType",
  "reasonCode"
]);
const CODE_KEY = /(Status|Type|Kind|Mode|Method|Role|Channel)$/;

const NUMBER_KEY =
  /(amount|Amount|total|Total|balance|Balance|quantity|Quantity|^count$|Count$|^limit$|^page$|days|Days|hours|Hours|percent|Percent|^sortOrder$|Order$|capacity|Capacity|^level$|Level$|weight|Weight|maxMarks|passMarks|fee|Fee|fine|Fine|charge|Charge|price|Price|cost|Cost|^version$|Version$|^year$|^period$|^periods$|Period$|Number$|number$|^month$)/;

const DATE_VALUE = /^\d{4}-\d{2}(-\d{2})?([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const DATE_KEY = /(^date$|Date$|^on$|On$|At$|^from$|From$|^to$|To$|^month$|Month$|^since$|Until$|^until$)/;

const denied = key => DENIED.some(pattern => pattern.test(key));

const keepScalar = (key, value) => {
  if (value === null || value === undefined || typeof value === "boolean") return true;
  if (denied(key)) return false;
  if (typeof value === "number") return NUMBER_KEY.test(key);
  if (typeof value !== "string") return false;
  if (ID_KEY.test(key) && ID_VALUE.test(value)) return true;
  if ((CODE_KEYS.has(key) || CODE_KEY.test(key)) && CODE_VALUE.test(value)) return true;
  if (DATE_KEY.test(key) && DATE_VALUE.test(value)) return true;
  /* An export's file format (csv, xlsx, pdf): read entries keep their filters (AR-C2A-5) */
  if (key === "format" && /^[a-z0-9]{1,10}$/.test(value)) return true;
  if (NUMBER_KEY.test(key) && /^-?\d+(\.\d+)?$/.test(value)) return true;
  return false;
};

/* The body as the audit trail keeps it (see above). Arrays of more than 50 items are
   summarised; keys are kept everywhere, so the entry still says what was sent. */
export const minimiseAuditPayload = (value, key = "") => {
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) return `[${value.length} items]`;
    return value.map(item => minimiseAuditPayload(item, key));
  }
  if (value && typeof value === "object") {
    if (value instanceof Date) return keepScalar(key, value.toISOString()) ? value : REDACTED;
    return Object.fromEntries(
      Object.entries(value)
        /* Secrets are dropped entirely, as before */
        .filter(([k]) => !DENIED[0].test(k))
        .map(([k, v]) => [k, denied(k) && v !== null && typeof v === "object" ? REDACTED : minimiseAuditPayload(v, k)])
    );
  }
  return keepScalar(key, value) ? value : REDACTED;
};
