import { fromMinor } from "../../../../common/money/money.js";
import { allocationService } from "../../../hostel/allocations/index.js";
import { assignmentService } from "../../../transport/assignments/index.js";
import { financeSettingsService } from "../../settings/index.js";
import { annualFees, installmentLines } from "../../shared/utils/invoiceMath.util.js";
import { installmentPeriod, periodCharge } from "../../shared/utils/periodCharges.util.js";

/* Charge calculation for TRANSPORT and HOSTEL fee structures (AUD-032).
   The basis is read once per structure: the year's transport assignments (with each stop's or
   its fee slab's monthly fee) or the hostel allocations overlapping the year (with each room's
   monthly fee), and the school's pro-rata rule. */

/* -> null for a CLASS structure, else { yearStart, yearEnd, rule, byStudent: Map(studentId -> segments) } */
export const usageBasis = async (ctx, structure, academicYear, studentIds = null, { dbc } = {}) => {
  if (structure.kind === "CLASS") return null;
  const segments =
    structure.kind === "TRANSPORT"
      ? await assignmentService.billingSegments(ctx, academicYear.id, studentIds, { dbc })
      : await allocationService.billingSegments(
          ctx,
          { fromDate: academicYear.startDate, toDate: academicYear.endDate },
          studentIds,
          { dbc }
        );
  return {
    yearStart: academicYear.startDate,
    yearEnd: academicYear.endDate,
    rule: await financeSettingsService.prorataRule(ctx, { dbc }),
    byStudent: Map.groupBy(segments, segment => segment.studentId)
  };
};

/* The line of one installment for a student: the months it covers at their stop's or room's
   monthly fee, by the pro-rata rule. Percentage concessions that cover the structure's fee
   head apply; fixed ones (annual amounts) do not. [] when nothing is due for the period. */
export const usageLines = (structure, plan, installment, concessions, basis, studentId) => {
  const index = plan.installments.findIndex(i => i.id === installment.id);
  const period = installmentPeriod(plan.installments, index, basis.yearStart, basis.yearEnd);
  const segments = (basis.byStudent.get(studentId) ?? []).filter(
    s => s.from <= period.to && (s.to ?? period.to) >= period.from
  );
  const { minor, months } = periodCharge(segments, period, basis.rule);
  if (!minor) return [];
  const percent = concessions.filter(c => c.concessionType === "PERCENT");
  const [line] = installmentLines(
    annualFees([{ feeHeadId: structure.feeHeadId, amount: fromMinor(minor) }], percent),
    [100],
    0
  );
  const partial = months.filter(m => m.days < m.of);
  const where = [...new Set(segments.map(s => s.label))].join(" / ");
  const part = partial.length
    ? `; part month: ${partial.map(m => `${m.month} ${m.days}/${m.of} days`).join(", ")}`
    : "";
  return [
    {
      feeHeadId: line.feeHeadId,
      description: `${structure.feeHead.name} (${installment.name}): ${where}${part}`,
      amount: line.amount,
      discount: line.discount,
      netAmount: line.netAmount,
      concessions: line.concessions.map(c => ({
        concessionId: c.concession.id,
        studentConcessionId: c.concession.grantId,
        name: c.concession.name,
        amount: c.amount
      }))
    }
  ];
};
