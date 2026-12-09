import { gte, lte, sql } from "drizzle-orm";
import { createCrudService } from "../../../../common/crud/crudService.js";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict } from "../../../../common/http/errors.js";
import { eachDay, maxDate, minDate } from "../../../../common/utils/date.util.js";
import { libraryClosures } from "../models/libraryClosure.schema.js";
import { libraryClosureRepository as closures } from "../repositories/libraryClosure.repository.js";

const base = createCrudService(closures, { entity: "Library closure" });

export const libraryClosureService = {
  ...base,

  list: (ctx, { page, limit, from, to }) =>
    closures.list(ctx.tenantId, {
      page,
      limit,
      conditions: [to && lte(libraryClosures.fromDate, to), from && gte(libraryClosures.toDate, from)].filter(Boolean)
    }),

  /* Closures never overlap, so each closed day belongs to one closure: two saves at once
     are serialized by a per-school lock, then any closure touching the dates is refused */
  create: (ctx, data) =>
    transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`library-closures:${ctx.tenantId}`}, 0))`);
      const [clash] = await closures.overlapping(ctx.tenantId, data.fromDate, data.toDate, { dbc: tx });
      if (clash) {
        const when = clash.fromDate === clash.toDate ? clash.fromDate : `${clash.fromDate} to ${clash.toDate}`;
        throw conflict(
          `These dates overlap the closure on ${when} (${clash.reason}). Remove that closure first, or choose other dates`
        );
      }
      return closures.create(ctx.tenantId, { ...data, createdBy: ctx.userId }, { dbc: tx });
    }),

  /* For the library calendar: every closed day in [from, to], each counted once even if
     closures saved before overlaps were refused cover it twice */
  daysBetween: async (ctx, from, to) => {
    const days = new Set();
    for (const closure of await closures.overlapping(ctx.tenantId, from, to)) {
      for (const day of eachDay(maxDate(from, closure.fromDate), minDate(to, closure.toDate))) days.add(day);
    }
    return days;
  }
};
