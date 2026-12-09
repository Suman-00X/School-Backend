/* Enum values used by the users module's tables and validators (single source) */
export const USER_STATUSES = ["ACTIVE", "INACTIVE", "BLOCKED"];
export const GENDERS = ["MALE", "FEMALE", "OTHER"];
export const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME"];
export const PARENT_RELATIONS = ["FATHER", "MOTHER", "GUARDIAN"];
/* A student's own sign-in: as the class says, always, or never (followed through a parent) */
export const STUDENT_LOGIN_MODES = ["CLASS", "ALLOWED", "NONE"];
/* Roles that may have no email and sign in by mobile number or username (AUD-013) */
export const FAMILY_ROLES = ["STUDENT", "PARENT"];
/* A student's social category and religion are codes of these lists, kept as text (AUD-143).
   The lists follow UDISE+ (Data Capture Format 2025-26, 4.1.13 social category, 4.1.14 minority
   group); the government export maps each code to its UDISE+ number. Students saved before the
   lists may still hold free text: it is shown as it is, and the export maps it by pattern and
   flags it. Code -> label. */
export const SOCIAL_CATEGORIES = { GENERAL: "General", SC: "SC", ST: "ST", OBC: "OBC" };
export const RELIGIONS = {
  HINDU: "Hindu",
  MUSLIM: "Muslim",
  CHRISTIAN: "Christian",
  SIKH: "Sikh",
  BUDDHIST: "Buddhist",
  PARSI: "Parsi",
  JAIN: "Jain",
  OTHER: "Other"
};
/* "OBC" -> "OBC", "HINDU" -> "Hindu"; old free text is returned as it is */
export const socialCategoryLabel = value => SOCIAL_CATEGORIES[value] ?? value;
export const religionLabel = value => RELIGIONS[value] ?? value;

/* A school-issued username */
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,39}$/;

/* Columns embedded when a profile includes its user account */
export const USER_SUMMARY_COLUMNS = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  username: true,
  role: true
};

export const toUserSummary = user =>
  Object.fromEntries(Object.keys(USER_SUMMARY_COLUMNS).map(key => [key, user[key] ?? null]));
