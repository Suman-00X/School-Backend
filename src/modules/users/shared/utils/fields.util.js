/* Field groups of a person record (need-to-know, AR-C2A-1): the response leaves out what the
   caller may not read; nothing is blanked or masked, the keys are absent */

/* The account summary's contact details and sign-in name (users.email, phone, username) */
export const CONTACT_FIELDS = ["email", "phone", "username"];

/* A copy of the row without these keys */
export const omitFields = (row, keys) =>
  row && Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key)));

/* A profile with its embedded `user` summary, without the contact details */
export const withoutContact = row => (row?.user ? { ...row, user: omitFields(row.user, CONTACT_FIELDS) } : row);

/* A version conflict (409) carries the record as stored: show it through the same view as a
   read, so a stale edit never returns fields the caller may not see */
export const viewConflict = async (promise, view) => {
  try {
    return await promise;
  } catch (error) {
    for (const detail of error.details ?? []) if (detail?.current) detail.current = await view(detail.current);
    throw error;
  }
};
