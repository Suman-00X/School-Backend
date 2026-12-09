import { and, eq, ilike, inArray, or } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";
import { users } from "../../accounts/models/user.schema.js";
import { searchName } from "../../../../common/database/search.js";

/* A LIKE pattern for part of a value, any case; % and _ typed by a person match literally */
export const containsPattern = search => `%${search.replace(/[\\%_]/g, char => `\\${char}`)}%`;

/* The account matches ?search=: part of its name (first, middle, last, or first and last), email
   or phone. A condition on the account itself (accounts list). */
export const accountMatches = (tenantId, search) => {
  const pattern = containsPattern(search);
  return and(
    eq(users.tenantId, tenantId),
    or(
      ilike(searchName(users.firstName, users.middleName, users.lastName), pattern),
      ilike(searchName(users.firstName, users.lastName), pattern),
      ilike(users.email, pattern),
      ilike(users.phone, pattern)
    )
  );
};

/* ?search= on a list of profiles (parents, staff, teachers): the account's name, email or phone
   (as accountMatches), or one of the profile's own code columns (parent code, employee code) */
export const profileSearchCondition = (tenantId, search, { userIdColumn, codeColumns = [] }) => {
  const pattern = containsPattern(search);
  return or(
    ...codeColumns.map(column => ilike(column, pattern)),
    inArray(userIdColumn, db.select({ id: users.id }).from(users).where(accountMatches(tenantId, search)))
  );
};
