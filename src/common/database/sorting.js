import { sql } from "drizzle-orm";

/* ?sort=field or field:asc / field:desc on list endpoints.

   The validator allowlists the fields (sortParam in common/validation/schemas.js), the service
   maps each to a column or SQL expression and hands the result to repository.list:

     const SORTS = { name: lower(users.lastName), dueDate: invoices.dueDate };
     repository.list(tenantId, { ..., orderBy: sortOrder(sort, SORTS) });

   A field may map to several expressions (ties broken in that order). Empty values sort last in
   both directions; repository.list adds the row id as the final tie-breaker, so pages never
   repeat or skip a row. No sort: undefined (the repository's default order). */
export const sortOrder = (sort, columns) => {
  if (!sort) return undefined;
  const [field, direction = "asc"] = sort.split(":");
  const column = columns[field];
  if (!column) return undefined;
  const keyword = direction === "desc" ? sql.raw("desc nulls last") : sql.raw("asc nulls last");
  return (Array.isArray(column) ? column : [column]).map(expression => sql`${expression} ${keyword}`);
};

/* Case-insensitive text order */
export const lowerOf = expression => sql`lower(${expression})`;
