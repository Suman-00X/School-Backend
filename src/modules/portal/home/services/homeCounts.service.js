import { hasPermission } from "../../../../common/auth/grants.js";
import { badRequest } from "../../../../common/http/errors.js";
import { tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { z } from "../../../../common/validation/zod.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { classService } from "../../../academics/classes/index.js";
import { gradingService } from "../../../academics/grading/index.js";
import { sectionService } from "../../../academics/sections/index.js";
import { subjectService } from "../../../academics/subjects/index.js";
import { feeStructureService } from "../../../finance/fee-structures/index.js";
import { invoiceService } from "../../../finance/invoices/index.js";
import { paymentService } from "../../../finance/payments/index.js";
import { queueService } from "../../../helpdesk/tickets/index.js";
import { leaveRequestService } from "../../../hr/leaves/index.js";
import { itemService } from "../../../inventory/items/index.js";
import { loanService } from "../../../library/loans/index.js";
import { staffService } from "../../../users/staff/index.js";
import { studentService } from "../../../users/students/index.js";
import { teacherService } from "../../../users/teachers/index.js";

/* The home page's counts (AUD-155): the Get started card's records and the Today figures.
   Each is the total of the list the card opens, read through that list's own service (same
   filters, same scope: a teacher counts only their students) and only when the caller holds
   every permission named: the list's and the card's. A year-bound count needs a year.
   They used to be one list request each, asked for one row just to read its total. */
const COUNTS = [
  { key: "classes", permissions: ["academics.classes.read"], list: classService.list },
  { key: "sections", permissions: ["academics.sections.read"], year: true, list: sectionService.list },
  { key: "students", permissions: ["users.students.read"], list: studentService.list },
  { key: "teachers", permissions: ["users.teachers.read"], list: teacherService.list },
  { key: "staff", permissions: ["users.staff.read"], list: staffService.list },
  { key: "subjects", permissions: ["academics.subjects.read"], list: subjectService.list },
  { key: "gradeScales", permissions: ["academics.gradeScales.read"], list: gradingService.list },
  { key: "feeStructures", permissions: ["finance.feeStructures.read"], year: true, list: feeStructureService.list },
  {
    key: "overdueInvoices",
    permissions: ["finance.invoices.read"],
    year: true,
    list: invoiceService.list,
    query: () => ({ overdue: true })
  },
  {
    key: "paymentsToday",
    permissions: ["finance.payments.read"],
    list: paymentService.list,
    query: today => ({ from: today, to: today })
  },
  {
    key: "overdueLoans",
    permissions: ["library.loans.read"],
    list: loanService.list,
    query: () => ({ overdue: true })
  },
  {
    key: "pendingLeave",
    permissions: ["hr.leaveRequests.read", "hr.leaveRequests.decide"],
    list: leaveRequestService.list,
    query: () => ({ status: "PENDING" })
  },
  { key: "lowStock", permissions: ["inventory.items.read"], list: itemService.list, query: () => ({ lowStock: true }) },
  {
    key: "unassignedTickets",
    permissions: ["helpdesk.tickets.handle"],
    list: queueService.list,
    query: () => ({ view: "UNASSIGNED" })
  }
];

export const HOME_COUNT_KEYS = COUNTS.map(count => count.key);

/* One row is read with each total (the lists' own reads); only the total is kept */
const ONE_ROW = { page: 1, limit: 1 };
const uuid = z.uuid();

/* The year in X-Academic-Year-Id, else the current one; null when there is none */
const yearOf = async (ctx, academicYearId) => {
  if (!academicYearId) return academicYearService.findCurrent(ctx);
  if (!uuid.safeParse(academicYearId).success) throw badRequest("X-Academic-Year-Id header must be a valid id");
  return academicYearService.findById(ctx, academicYearId);
};

export const homeCountsService = {
  counts: async (ctx, { academicYearId } = {}) => {
    const [year, today] = await Promise.all([yearOf(ctx, academicYearId), tenantToday(ctx.tenantId)]);
    /* The year-bound services read the year as the X-Academic-Year-Id middleware sets it */
    const inYear = year && { ...ctx, academicYear: year, academicYearId: year.id };
    const allowed = await Promise.all(
      COUNTS.map(async count => {
        if (count.year && !inYear) return false;
        const held = await Promise.all(count.permissions.map(key => hasPermission(ctx, key)));
        return held.every(Boolean);
      })
    );
    const shown = COUNTS.filter((_, i) => allowed[i]);
    const totals = await Promise.all(
      shown.map(async count => {
        const page = await count.list(count.year ? inYear : ctx, { ...count.query?.(today), ...ONE_ROW });
        return page.meta.total;
      })
    );
    return {
      academicYearId: year?.id ?? null,
      today,
      counts: Object.fromEntries(shown.map((count, i) => [count.key, totals[i]]))
    };
  }
};
