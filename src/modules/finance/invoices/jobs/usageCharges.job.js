import { transaction } from "../../../../common/database/postgres.js";
import { subscribe } from "../../../../common/events/events.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { HOSTEL_STAY_CHANGED } from "../../../hostel/allocations/index.js";
import { TRANSPORT_USE_CHANGED } from "../../../transport/assignments/index.js";
import { installmentPlanService } from "../../installment-plans/index.js";
import { invoiceIssuingService } from "../services/invoiceIssuing.service.js";

/* A student joined, left or changed transport or a hostel bed (AUD-032): their unpaid
   invoices of the year are re-priced by the pro-rata rule (a term's transport invoice for a
   student who left mid-term comes down; one for a period they no longer use is cancelled).
   Invoices with money on them stay as they are. An archived year is not touched. */
const reprice = async (tenantId, studentId, academicYearId) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const year = await academicYearService.findById(ctx, academicYearId);
  if (!year || year.archivedAt) return;
  await transaction(async tx => {
    await installmentPlanService.lockStudents(ctx, year.id, [studentId], { dbc: tx });
    await invoiceIssuingService.recalculateUnpaid(ctx, studentId, year.id, { dbc: tx });
  });
};

subscribe(TRANSPORT_USE_CHANGED, "finance.repriceTransport", ({ tenantId, studentId, academicYearId }) =>
  reprice(tenantId, studentId, academicYearId)
);

/* Hostel stays are not tied to a year: the current year (and the one today falls in) is re-priced */
subscribe(HOSTEL_STAY_CHANGED, "finance.repriceHostel", async ({ tenantId, studentId }) => {
  const ctx = { tenantId, role: "SYSTEM" };
  const years = [
    await academicYearService.findCurrent(ctx),
    await academicYearService.findContaining(ctx, await tenantToday(tenantId))
  ].filter(Boolean);
  for (const yearId of new Set(years.map(year => year.id))) await reprice(tenantId, studentId, yearId);
});
