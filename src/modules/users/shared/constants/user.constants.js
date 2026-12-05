/* Enum values used by the users module's tables and validators (single source) */
export const USER_STATUSES = ["ACTIVE", "INACTIVE", "BLOCKED"];
export const GENDERS = ["MALE", "FEMALE", "OTHER"];
export const EMPLOYMENT_TYPES = ["FULL_TIME", "PART_TIME"];
export const PARENT_RELATIONS = ["FATHER", "MOTHER", "GUARDIAN"];
/* A student's own sign-in: as the class says, always, or never (followed through a parent) */
export const STUDENT_LOGIN_MODES = ["CLASS", "ALLOWED", "NONE"];
/* Roles that may have no email and sign in by mobile number or username (AUD-013) */
export const FAMILY_ROLES = ["STUDENT", "PARENT"];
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
