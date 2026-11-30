import { sql } from "drizzle-orm";
import { db } from "../../../../common/database/postgres.js";

/* Read model for helpdesk reports (tenant- and is_active-filtered). Dates are the school's
   local dates (created_at in its time zone); "now" figures (open) ignore the range. */
const rows = async query => (await db.execute(query)).rows;

const inRange = (tz, from, to) => sql`(t.created_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date`;

/* SLA disabled (D-89): the overdue, response-time and SLA-met figures used these
const RUNNING = sql`t.status IN ('OPEN', 'IN_PROGRESS', 'REOPENED')`;
const FIRST_RESPONSE_LATE = sql`(${RUNNING} AND t.first_responded_at IS NULL AND t.first_response_due_at < now())`;
const RESOLUTION_LATE = sql`(${RUNNING} AND t.resolution_due_at < now())`;
*/

export const reportQueries = {
  /* Tickets still being worked on, now */
  openNow: async tenantId =>
    (
      await rows(sql`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE t.status = 'OPEN')::int AS "open",
               count(*) FILTER (WHERE t.status = 'IN_PROGRESS')::int AS "inProgress",
               count(*) FILTER (WHERE t.status = 'ON_HOLD')::int AS "onHold",
               count(*) FILTER (WHERE t.status = 'REOPENED')::int AS "reopened",
               count(*) FILTER (WHERE t.assignee_id IS NULL)::int AS unassigned
               /* SLA disabled (D-89): overdue, "firstResponseOverdue", "resolutionOverdue" */
        FROM helpdesk_tickets t
        WHERE t.tenant_id = ${tenantId} AND t.is_active
          AND t.status IN ('OPEN', 'IN_PROGRESS', 'ON_HOLD', 'REOPENED')`)
    )[0],

  /* Raised in the range: how many and how satisfied.
     SLA disabled (D-89): it also selected how fast they were answered and resolved:
       round((avg(extract(epoch FROM t.first_responded_at - t.created_at)) / 3600)::numeric, 1)::float8
         AS "avgFirstResponseHours",
       round((avg(extract(epoch FROM t.resolved_at - t.created_at)) / 3600)::numeric, 1)::float8
         AS "avgResolutionHours",
       count(*) FILTER (WHERE t.first_responded_at IS NOT NULL)::int AS responded,
       count(*) FILTER (WHERE t.first_responded_at <= t.first_response_due_at)::int AS "respondedInTime",
       count(*) FILTER (WHERE t.resolved_at <= t.resolution_due_at)::int AS "resolvedInTime" */
  summary: async (tenantId, tz, from, to) =>
    (
      await rows(sql`
        SELECT count(*)::int AS raised,
               count(*) FILTER (WHERE t.resolved_at IS NOT NULL)::int AS resolved,
               count(*) FILTER (WHERE t.status = 'CLOSED')::int AS closed,
               count(*) FILTER (WHERE t.status = 'CANCELLED')::int AS withdrawn,
               count(*) FILTER (WHERE t.is_anonymous)::int AS anonymous,
               /* SLA disabled (D-89): the times, see above summary */
               round(avg(t.rating)::numeric, 2)::float8 AS "averageRating",
               count(t.rating)::int AS ratings,
               count(*) FILTER (WHERE t.rating = 1)::int AS "rated1",
               count(*) FILTER (WHERE t.rating = 2)::int AS "rated2",
               count(*) FILTER (WHERE t.rating = 3)::int AS "rated3",
               count(*) FILTER (WHERE t.rating = 4)::int AS "rated4",
               count(*) FILTER (WHERE t.rating = 5)::int AS "rated5"
        FROM helpdesk_tickets t
        WHERE t.tenant_id = ${tenantId} AND t.is_active AND ${inRange(tz, from, to)}`)
    )[0],

  /* Per category: raised in the range, and open now. Removed categories keep their
     tickets, so categories are not filtered on is_active. */
  byCategory: (tenantId, tz, from, to) =>
    rows(sql`
      SELECT c.id AS "categoryId", c.name, c.is_enabled AS "isEnabled", c.is_active AS "isActive",
             count(t.id) FILTER (WHERE ${inRange(tz, from, to)})::int AS raised,
             count(t.id) FILTER (WHERE t.status IN ('OPEN', 'IN_PROGRESS', 'ON_HOLD', 'REOPENED'))::int AS "openNow",
             /* SLA disabled (D-89): "overdueNow" */
             round(avg(t.rating) FILTER (WHERE ${inRange(tz, from, to)})::numeric, 2)::float8 AS "averageRating"
      FROM helpdesk_categories c
      LEFT JOIN helpdesk_tickets t ON t.category_id = c.id AND t.is_active
      WHERE c.tenant_id = ${tenantId} AND (c.is_active OR t.id IS NOT NULL)
      GROUP BY c.id, c.name, c.is_enabled, c.is_active, c.sort_order
      ORDER BY c.sort_order, c.name`),

  /* Raised in the range per value of a column (type or priority) */
  countBy: (tenantId, tz, from, to, column) =>
    rows(sql`
      SELECT ${sql.raw(`t.${column}`)}::text AS key, count(*)::int AS raised
      FROM helpdesk_tickets t
      WHERE t.tenant_id = ${tenantId} AND t.is_active AND ${inRange(tz, from, to)}
      GROUP BY 1`),

  /* Raised and resolved per month of the range ("2026-07") */
  monthly: (tenantId, tz, from, to) =>
    rows(sql`
      WITH months AS (
        SELECT to_char(m, 'YYYY-MM') AS month
        FROM generate_series(date_trunc('month', ${from}::date), date_trunc('month', ${to}::date), interval '1 month') m
      ),
      raised AS (
        SELECT to_char(t.created_at AT TIME ZONE ${tz}, 'YYYY-MM') AS month, count(*)::int AS n
        FROM helpdesk_tickets t
        WHERE t.tenant_id = ${tenantId} AND t.is_active AND ${inRange(tz, from, to)}
        GROUP BY 1
      ),
      resolved AS (
        SELECT to_char(t.resolved_at AT TIME ZONE ${tz}, 'YYYY-MM') AS month, count(*)::int AS n
        FROM helpdesk_tickets t
        WHERE t.tenant_id = ${tenantId} AND t.is_active AND t.resolved_at IS NOT NULL
          AND (t.resolved_at AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
        GROUP BY 1
      )
      SELECT months.month, coalesce(raised.n, 0)::int AS raised, coalesce(resolved.n, 0)::int AS resolved
      FROM months
      LEFT JOIN raised ON raised.month = months.month
      LEFT JOIN resolved ON resolved.month = months.month
      ORDER BY months.month`)
};
