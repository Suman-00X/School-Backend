import { and, count, desc, eq, gt, inArray, max, sql } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
import { NEGATIVE_KINDS } from "../constants/behaviourRemark.constants.js";
import { behaviourCategories } from "../models/behaviourCategory.schema.js";
import { behaviourRemarks as r } from "../models/behaviourRemark.schema.js";

const base = createRepository({ table: r, queryKey: "behaviourRemarks" });

/* Merit points of the matching rows: earned and lost (both >= 0) */
const points = {
  earned: sql`coalesce(sum(${r.points}) filter (where ${r.points} > 0), 0)`.mapWith(Number),
  lost: sql`coalesce(-sum(${r.points}) filter (where ${r.points} < 0), 0)`.mapWith(Number)
};

const kindCount = kind => sql`count(*) filter (where ${r.kind} = ${kind})`.mapWith(Number);

/* Every query below reads the tenant's active remarks plus `conditions`; one SQL statement each */
export const behaviourRemarkRepository = {
  ...base,

  /* Counts per kind, how many wait for a parent's acknowledgement (staff-only entries never
     do), the latest date and the points */
  summary: async (tenantId, conditions = []) => {
    const rows = await db
      .select({
        kind: r.kind,
        count: count(),
        unacknowledged: sql`count(*) filter (where ${r.acknowledgedAt} is null and not ${r.staffOnly})`.mapWith(Number),
        lastOn: max(r.occurredOn),
        ...points
      })
      .from(r)
      .where(scoped(r, tenantId, ...conditions))
      .groupBy(r.kind);
    return rows;
  },

  /* Ids of the matching remarks, as a subquery (follow-ups reach their remark's visibility) */
  idsWhere: (tenantId, conditions = []) =>
    db
      .select({ id: r.id })
      .from(r)
      .where(scoped(r, tenantId, ...conditions)),

  /* Per month ("2026-07") and kind: entries and points */
  monthly: (tenantId, conditions = []) => {
    const month = sql`to_char(${r.occurredOn}, 'YYYY-MM')`;
    return db
      .select({ month: month.mapWith(String), kind: r.kind, count: count(), ...points })
      .from(r)
      .where(scoped(r, tenantId, ...conditions))
      .groupBy(month, r.kind);
  },

  /* Per category: entries of each kind and points */
  byCategory: (tenantId, conditions = []) =>
    db
      .select({
        categoryId: r.categoryId,
        label: behaviourCategories.label,
        polarity: behaviourCategories.polarity,
        count: count(),
        appreciations: kindCount("APPRECIATION"),
        notes: kindCount("NOTE"),
        concerns: kindCount("CONCERN"),
        incidents: kindCount("INCIDENT"),
        ...points
      })
      .from(r)
      .innerJoin(behaviourCategories, eq(behaviourCategories.id, r.categoryId))
      .where(scoped(r, tenantId, ...conditions))
      .groupBy(r.categoryId, behaviourCategories.label, behaviourCategories.polarity, behaviourCategories.sortOrder)
      .orderBy(desc(count()), behaviourCategories.sortOrder),

  bySeverity: (tenantId, conditions = []) =>
    db
      .select({ severity: r.severity, count: count() })
      .from(r)
      .where(scoped(r, tenantId, sql`${r.severity} is not null`, ...conditions))
      .groupBy(r.severity),

  /* Per student: points and entries of each kind (leaderboards) */
  perStudent: (tenantId, conditions = []) =>
    db
      .select({
        studentId: r.studentId,
        appreciations: kindCount("APPRECIATION"),
        concerns: kindCount("CONCERN"),
        incidents: kindCount("INCIDENT"),
        ...points
      })
      .from(r)
      .where(scoped(r, tenantId, ...conditions))
      .groupBy(r.studentId),

  /* Students with concerns or incidents after `recentFrom` (up to `to`), against the period
     from `previousFrom` to `recentFrom`: the biggest rise first. sectionId: of their latest. */
  watchList: (tenantId, conditions, { previousFrom, recentFrom, to, limit }) => {
    const recent = sql`count(*) filter (where ${r.occurredOn} > ${recentFrom})`;
    const previous = sql`count(*) filter (where ${r.occurredOn} <= ${recentFrom})`;
    return db
      .select({
        studentId: r.studentId,
        sectionId: sql`(array_agg(${r.sectionId} order by ${r.occurredOn} desc))[1]`.mapWith(String),
        recent: recent.mapWith(Number),
        previous: previous.mapWith(Number),
        lastOn: max(r.occurredOn)
      })
      .from(r)
      .where(
        scoped(
          r,
          tenantId,
          inArray(r.kind, NEGATIVE_KINDS),
          gt(r.occurredOn, previousFrom),
          sql`${r.occurredOn} <= ${to}`,
          ...conditions
        )
      )
      .groupBy(r.studentId)
      .having(gt(recent, 0))
      .orderBy(desc(sql`${recent} - ${previous}`), desc(recent))
      .limit(limit);
  },

  /* Entries per category, for the categories list (in use: deactivate, don't remove) */
  countByCategory: async (tenantId, categoryIds) => {
    if (!categoryIds.length) return new Map();
    const rows = await db
      .select({ categoryId: r.categoryId, count: count() })
      .from(r)
      .where(and(eq(r.tenantId, tenantId), eq(r.isActive, true), inArray(r.categoryId, categoryIds)))
      .groupBy(r.categoryId);
    return new Map(rows.map(row => [row.categoryId, row.count]));
  }
};
