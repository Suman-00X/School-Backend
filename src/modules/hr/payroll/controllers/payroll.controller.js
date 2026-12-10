import { createCrudController } from "../../../../common/crud/crudController.js";
import { sendFile } from "../../../../common/export/exporters.js";
import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { employeeSalaryService } from "../services/employeeSalary.service.js";
import { payrollRunService } from "../services/payrollRun.service.js";
import { payslipService } from "../services/payslip.service.js";
import { salaryComponentService } from "../services/salaryComponent.service.js";
import { fullName, plural } from "../../../../common/utils/format.util.js";
import { monthLabel } from "../../shared/utils/period.util.js";

/* Amounts in messages as the school writes them ("₹11,66,900.00", D-90) */
const moneyFor = async ctx => (await schoolFormat(ctx.tenantId)).money;

const runSummary = async (ctx, run) => {
  const money = await moneyFor(ctx);
  const skipped = run.withoutSalary?.length
    ? `; ${plural(run.withoutSalary.length, "employee")} without a salary skipped`
    : "";
  return `${plural(run.employeeCount, "payslip")}, net pay ${money(run.totalNet)}${skipped}`;
};

export const salaryComponentController = createCrudController(salaryComponentService, {
  singular: "Salary component",
  plural: "Salary components",
  idParam: "componentId"
});

export const employeeSalaryController = {
  create: async (req, res) => {
    const salary = await employeeSalaryService.create(req.context, req.body);
    const money = await moneyFor(req.context);
    /* A preview's arrears, or those the new revision owes */
    const arrears = salary.dryRun ? salary.arrears : salary.arrearsDue;
    const owed = arrears
      ? `; arrears of ${money(arrears.amount)} for ${arrears.label} go with the next payroll run`
      : "";
    if (salary.dryRun) {
      /* A check writes nothing: no audit entry */
      res.locals.skipAudit = true;
      return ok(res, salary, `The revision can be saved${owed}`);
    }
    return created(
      res,
      salary,
      `Salary revision for ${fullName(salary.user)} effective ${salary.effectiveFrom}: basic ${money(salary.monthlyBasic)}${owed}`
    );
  },

  list: async (req, res) =>
    paginated(res, await employeeSalaryService.list(req.context, req.query), "Salary revisions retrieved successfully"),

  getById: async (req, res) =>
    ok(
      res,
      await employeeSalaryService.getById(req.context, req.params.salaryId),
      "Salary revision retrieved successfully"
    )
};

export const payrollRunController = {
  remove: async (req, res) => {
    const run = await payrollRunService.remove(req.context, req.params.runId);
    return done(res, `Draft payroll run for ${monthLabel(run.month)} deleted`);
  },

  create: async (req, res) => {
    const run = await payrollRunService.create(req.context, req.body);
    return created(res, run, `Draft payroll for ${run.monthLabel} created: ${await runSummary(req.context, run)}`);
  },

  recalculate: async (req, res) => {
    const run = await payrollRunService.recalculate(req.context, req.params.runId);
    return ok(res, run, `Payroll for ${run.monthLabel} recalculated: ${await runSummary(req.context, run)}`);
  },

  finalize: async (req, res) => {
    const run = await payrollRunService.finalize(req.context, req.params.runId);
    return ok(res, run, `Payroll for ${run.monthLabel} finalized: ${await runSummary(req.context, run)}`);
  },

  list: async (req, res) =>
    paginated(res, await payrollRunService.list(req.context, req.query), "Payroll runs retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await payrollRunService.getById(req.context, req.params.runId), "Payroll run retrieved successfully"),

  payslips: async (req, res) =>
    paginated(
      res,
      await payrollRunService.payslips(req.context, req.params.runId, req.query),
      "Payslips retrieved successfully"
    )
};

const sendPdf = async (req, res, payslip) =>
  sendFile(res, { ...(await payslipService.pdf(req.context, payslip)), format: "pdf" });

export const payslipController = {
  getById: async (req, res) =>
    ok(res, await payslipService.getById(req.context, req.params.payslipId), "Payslip retrieved successfully"),

  pdf: async (req, res) => sendPdf(req, res, await payslipService.getById(req.context, req.params.payslipId)),

  mine: async (req, res) =>
    paginated(res, await payslipService.mine(req.context, req.query), "Your payslips retrieved successfully"),

  getMine: async (req, res) =>
    ok(res, await payslipService.getMine(req.context, req.params.payslipId), "Payslip retrieved successfully"),

  myPdf: async (req, res) => sendPdf(req, res, await payslipService.getMine(req.context, req.params.payslipId))
};
