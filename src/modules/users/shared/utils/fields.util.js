/* Field groups of a person record (need-to-know, AR-C2A-1): the response leaves out what the
   caller may not read; nothing is blanked or masked, the keys are absent */

/* The account summary's contact details (users.email, users.phone) */
export const CONTACT_FIELDS = ["email", "phone"];

/* A copy of the row without these keys */
export const omitFields = (row, keys) =>
  row && Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));

/* A profile with its embedded `user` summary, without the contact details */
export const withoutContact = row => (row?.user ? { ...row, user: omitFields(row.user, CONTACT_FIELDS) } : row);
