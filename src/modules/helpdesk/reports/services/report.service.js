import { unprocessable } from "../../../../common/http/errors.js";
import { getTenant, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { addMonths } from "../../../../common/utils/date.util.js";
import { TICKET_PRIORITIES, TICKET_TYPES } from "../../shared/constants/helpdesk.constants.js";
import { reportQueries } from "../repositories/report.queries.js";

/* At most two years of months in one report */
const MAX_MONTHS = 24;

/* SLA disabled (D-89): const percent = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null); */

/* Every key present, in the enum's order */
const countsOf = (keys, rows) => keys.map(key => ({ key, raised: rows.find(r => r.key === key)?.raised ?? 0 }));

export const reportService = {
  /* The dashboard: open now; for tickets raised between from and to (default: the last 12
     months), volume and satisfaction, per category, type, priority and month. Anonymous
     tickets are counted, never named. */
  summary: async (ctx, query) => {
    const today = await tenantToday(ctx.tenantId);
    const to = query.to ?? today;
    const from = query.from ?? `${addMonths(to, -11).slice(0, 7)}-01`;
    if (from > to) throw unprocessable("from must be on or before to");
    if (addMonths(from, MAX_MONTHS) <= to) throw unprocessable(`A report covers at most ${MAX_MONTHS} months`);
    const tz = (await getTenant(ctx.tenantId))?.timezone ?? "UTC";

    const [open, summary, categories, types, priorities, monthly] = await Promise.all([
      reportQueries.openNow(ctx.tenantId),
      reportQueries.summary(ctx.tenantId, tz, from, to),
      reportQueries.byCategory(ctx.tenantId, tz, from, to),
      reportQueries.countBy(ctx.tenantId, tz, from, to, "type"),
      reportQueries.countBy(ctx.tenantId, tz, from, to, "priority"),
      reportQueries.monthly(ctx.tenantId, tz, from, to)
    ]);

    return {
      range: { from, to },
      open,
      volume: {
        raised: summary.raised,
        resolved: summary.resolved,
        closed: summary.closed,
        withdrawn: summary.withdrawn,
        anonymous: summary.anonymous
      },
      /* SLA disabled (D-89): average response and resolution times, and the share within the SLA
      times: {
        avgFirstResponseHours: summary.avgFirstResponseHours,
        avgResolutionHours: summary.avgResolutionHours,
        firstResponseSlaMet: percent(summary.respondedInTime, summary.responded),
        resolutionSlaMet: percent(summary.resolvedInTime, summary.resolved)
      },
      */
      satisfaction: {
        average: summary.averageRating,
        ratings: summary.ratings,
        distribution: [1, 2, 3, 4, 5].map(stars => ({ stars, count: summary[`rated${stars}`] }))
      },
      byCategory: categories.filter(c => c.isActive || c.raised || c.openNow),
      byType: countsOf(TICKET_TYPES, types),
      byPriority: countsOf(TICKET_PRIORITIES, priorities),
      monthly
    };
  }
};
