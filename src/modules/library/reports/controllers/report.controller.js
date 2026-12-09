import { sendTable } from "../../../../common/export/exporters.js";
import { ok, okPage } from "../../../../common/http/responses.js";
import { buildPageMeta } from "../../../../common/utils/pagination.util.js";
import { reportService } from "../services/report.service.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* JSON by default; ?format=csv|xlsx downloads the same report as a file (every row).
   `rows`: the report's list that grows with the school; JSON sends it a page at a time
   (?page=&limit=, meta as on other lists) while the totals still cover every row.
   message(data, format): format is the school's (amounts as it writes them, D-90). */
const report =
  (build, message, { rows } = {}) =>
  async (req, res) => {
    const { data, table } = await build(req);
    if (req.query.format) return sendTable(res, { ...table, format: req.query.format });
    const format = await schoolFormat(req.context.tenantId);
    if (!rows) return ok(res, data, message(data, format));
    const { page, limit } = req.query;
    const all = data[rows];
    const shown = { ...data, [rows]: all.slice((page - 1) * limit, page * limit) };
    return okPage(res, shown, buildPageMeta(page, limit, all.length), message(data, format));
  };

export const reportController = {
  currentLoans: report(
    req => reportService.currentLoans(req.context),
    data => `${plural(data.count, "item")} on loan, ${data.overdue} overdue`,
    { rows: "loans" }
  ),
  overdue: report(
    req => reportService.overdue(req.context),
    (data, { money }) => `${plural(data.count, "overdue item")}; late fines so far ${money(data.finesAccrued)}`,
    { rows: "loans" }
  ),
  finesCollected: report(
    req => reportService.finesCollected(req.context, req.query),
    (data, { money }) => `${money(data.collected)} in library fines collected from ${data.from} to ${data.to}`
  ),
  finesOutstanding: report(
    req => reportService.finesOutstanding(req.context),
    (data, { money }) => `${money(data.total)} outstanding from ${plural(data.borrowers.length, "borrower")}`,
    { rows: "borrowers" }
  ),
  mostBorrowed: report(
    req => reportService.mostBorrowed(req.context, req.query),
    data => `Most borrowed titles from ${data.from} to ${data.to}`
  ),
  inactiveBorrowers: report(
    req => reportService.inactiveBorrowers(req.context, req.query),
    data => `${plural(data.count, "borrower")} with no loan since ${data.since}`,
    { rows: "borrowers" }
  ),
  acquisitions: report(
    req => reportService.acquisitions(req.context, req.query),
    data => `${plural(data.count, "copy", "copies")} acquired from ${data.from} to ${data.to}`
  )
};
