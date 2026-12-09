import { desc, eq, inArray } from "drizzle-orm";
import { renderPdf } from "../../../../common/export/exporters.js";
import { notFound } from "../../../../common/http/errors.js";
import { getTenant } from "../../../../common/tenancy/tenant.service.js";
import { subtract } from "../../../../common/money/money.js";
import { ARREARS_CODE } from "../../shared/utils/payrollMath.util.js";
import { monthLabel, shortMonthLabel } from "../../shared/utils/period.util.js";
import { payslips } from "../models/payroll.schema.js";
import { payslipRepository } from "../repositories/payroll.repository.js";
import { plural, schoolFormatter } from "../../../../common/utils/format.util.js";

const withRun = { run: { columns: { id: true, month: true, status: true, finalizedAt: true } } };

/* Employees only ever see their own payslips, and only from finalized runs */
const ownFinalized = ctx => [
  eq(payslips.userId, ctx.userId),
  inArray(payslips.runId, payslipRepository.finalizedRunIds(ctx.tenantId))
];

const describeLine = line =>
  line.calculation === "PERCENT_OF_BASIC" ? `${line.name} (${line.value}% of basic)` : line.name;

/* Label-value pairs in two columns across the page width (P1: one 160 pt column wrapped
   "30 / 4 / 26" and the IFSC onto new lines and left half the page empty) */
const drawFields = (doc, fields, { left, width }) => {
  const gap = 24;
  const column = (width - gap) / 2;
  const labelWidth = 96;
  for (let i = 0; i < fields.length; i += 2) {
    const y = doc.y;
    let bottom = y;
    fields.slice(i, i + 2).forEach(([label, value], j) => {
      const x = left + j * (column + gap);
      doc.fontSize(9).fillColor("#555").text(label, x, y, { width: labelWidth });
      bottom = Math.max(bottom, doc.y);
      doc
        .fontSize(10)
        .fillColor("#000")
        .text(value === null || value === undefined || value === "" ? "-" : String(value), x + labelWidth, y, {
          width: column - labelWidth
        });
      bottom = Math.max(bottom, doc.y);
    });
    doc.y = bottom + 3;
  }
  doc.x = left;
};

/* The attendance summary: one boxed strip of figures */
const drawFigures = (doc, figures, { left, width }) => {
  const y = doc.y;
  const cell = width / figures.length;
  const height = 36;
  doc.lineWidth(0.5).strokeColor("#bbb").rect(left, y, width, height).stroke();
  figures.forEach(([label, value], i) => {
    const x = left + i * cell;
    if (i)
      doc
        .moveTo(x, y)
        .lineTo(x, y + height)
        .stroke();
    doc
      .fontSize(8)
      .fillColor("#555")
      .text(label, x + 8, y + 6, { width: cell - 16 });
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor("#000")
      .text(String(value), x + 8, y + 18, { width: cell - 16 });
    doc.font("Helvetica");
  });
  doc.x = left;
  doc.y = y + height + 6;
};

const drawPayslip = (doc, payslip, tenant) => {
  /* Amounts and dates in the school's currency, number grouping and time zone (D-90) */
  const format = schoolFormatter(tenant);
  const money = format.money;
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  const finalized = payslip.run?.status === "FINALIZED";

  doc.fontSize(18).text(tenant?.name ?? "School", { align: "center" });
  if (tenant?.address) doc.fontSize(9).fillColor("#555").text(tenant.address, { align: "center" });
  doc
    .moveDown()
    .fillColor("#000")
    .fontSize(14)
    .text(`Payslip for ${monthLabel(payslip.month)}`, { align: "center" });
  if (!finalized) {
    doc.fontSize(10).fillColor("#b00").text("DRAFT - not final", { align: "center" }).fillColor("#000");
  }
  doc.moveDown();

  /* Runs have no pay date of their own: a payslip is issued when its run is finalized */
  drawFields(
    doc,
    [
      ["Payslip number", payslip.payslipNumber ?? "Assigned on finalization"],
      ["Pay period", monthLabel(payslip.month)],
      ["Employee", payslip.employeeName],
      ["Issued on", finalized && payslip.run?.finalizedAt ? format.date(payslip.run.finalizedAt) : "Not finalized yet"],
      ["Employee code", payslip.employeeCode],
      ["Bank account", payslip.bankAccountMasked],
      ["Designation", payslip.designation ?? payslip.role],
      ["IFSC", payslip.bankAccountMasked ? payslip.bankIfsc : null],
      ["PAN", payslip.panMasked]
    ],
    { left, width }
  );
  doc.moveDown(0.5);

  const days = value => format.number(value, 1);
  drawFigures(
    doc,
    [
      ["Days in month", days(payslip.daysInMonth)],
      ["Paid days", days(payslip.paidDays)],
      ["Loss-of-pay days", days(payslip.lopDays)]
    ],
    { left, width }
  );

  const row = (label, amount, { bold = false } = {}) => {
    const y = doc.y;
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10);
    doc.text(label, left, y, { width: width - 140 });
    const bottom = doc.y;
    doc.text(money(amount), left + width - 140, y, { width: 140, align: "right" });
    doc.y = Math.max(bottom, doc.y);
    doc.x = left;
    doc.font("Helvetica");
  };
  /* Deductions print as negative amounts (zero stays plain) */
  const minus = amount => (Number(amount) ? -amount : 0);
  const section = title => doc.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text(title, left).font("Helvetica");

  section("Earnings");
  for (const line of payslip.earnings) row(describeLine(line), line.amount);
  row("Total earnings", payslip.totalEarnings, { bold: true });
  if (payslip.lopAmount > 0) row(`Loss of pay (${plural(payslip.lopDays, "day")})`, -payslip.lopAmount);
  row("Gross pay", payslip.grossPay, { bold: true });

  section("Deductions");
  for (const line of payslip.deductions) row(describeLine(line), minus(line.amount));
  row("Total deductions", minus(payslip.totalDeductions), { bold: true });

  doc.moveDown();
  row("Net pay", payslip.netPay, { bold: true });

  /* How arrears were worked out: each finalized month under the revised salary, against what
     its payslip paid (same days and loss of pay) */
  const arrears = payslip.earnings.filter(line => line.code === ARREARS_CODE && line.arrears);
  for (const line of arrears) {
    section(line.name);
    doc.fontSize(9).fillColor("#555").text("Gross pay due under the revised salary, less gross pay paid", left);
    doc.fillColor("#000");
    for (const m of line.arrears.months) {
      row(
        `${shortMonthLabel(m.month)} (${m.payslipNumber ?? "-"}): ${money(m.dueGross)} - ${money(m.paidGross)}`,
        subtract(m.dueGross, m.paidGross)
      );
    }
  }
  doc
    .moveDown(3)
    .fontSize(8)
    .fillColor("#555")
    .text("This is a computer-generated payslip and needs no signature.", left, doc.y, { width, align: "center" });
};

export const payslipService = {
  getById: async (ctx, payslipId) => {
    const payslip = await payslipRepository.findById(ctx.tenantId, payslipId, { with: withRun });
    if (!payslip) throw notFound("Payslip");
    return payslip;
  },

  mine: (ctx, { page, limit }) =>
    payslipRepository.list(ctx.tenantId, {
      page,
      limit,
      with: withRun,
      conditions: ownFinalized(ctx),
      orderBy: desc(payslips.month)
    }),

  /* Another employee's (or a draft) payslip is reported as not found */
  getMine: async (ctx, payslipId) => {
    const payslip = await payslipRepository.findOne(ctx.tenantId, [eq(payslips.id, payslipId), ...ownFinalized(ctx)], {
      with: withRun
    });
    if (!payslip) throw notFound("Payslip");
    return payslip;
  },

  /* Printable payslip -> { buffer, fileName } */
  pdf: async (ctx, payslip) => {
    const tenant = await getTenant(ctx.tenantId);
    const buffer = await renderPdf(doc => drawPayslip(doc, payslip, tenant));
    const name = payslip.employeeCode ?? payslip.employeeName.replace(/\s+/g, "-");
    return { buffer, fileName: `payslip-${payslip.payslipNumber ?? `${payslip.month}-draft`}-${name}` };
  }
};
