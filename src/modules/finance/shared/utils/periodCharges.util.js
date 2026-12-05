import { toMinor } from "../../../../common/money/money.js";
import { addDays, addMonths, daysBetween, maxDate, minDate } from "../../../../common/utils/date.util.js";

/* Month-based charges for transport and hostel structures (AUD-032), in integer minor units */

const monthStart = day => `${day.slice(0, 8)}01`;
const monthEnd = day => addDays(addMonths(monthStart(day), 1), -1);
const days = (from, to) => (to < from ? 0 : daysBetween(from, to) + 1);

/* The dates installment `index` of a plan covers: the first from the year's start, each later
   one from the first of its due date's month, each until the next one starts; the last until
   the year's end. Two installments due in one month leave the first covering nothing. */
export const installmentPeriod = (installments, index, yearStart, yearEnd) => {
  const startOf = i =>
    i === 0 ? yearStart : minDate(maxDate(yearStart, monthStart(installments[i].dueDate)), yearEnd);
  const from = startOf(index);
  const to = index === installments.length - 1 ? yearEnd : addDays(startOf(index + 1), -1);
  return { from, to };
};

/* What a student's segments ([{ from, to (null: open-ended), monthlyFee }]) cost over a period,
   month by month. A month is cut to the period; a student on it all those days pays the
   month's fee (weighted by days when the fee changed within it, as on a stop change). A
   month used only in part is charged by the rule (PRORATA_RULES).
   -> { minor, months: [{ month: "2026-04", days, of, minor }] } */
export const periodCharge = (segments, { from, to }, rule) => {
  const months = [];
  for (let month = monthStart(from); month <= to; month = addMonths(month, 1)) {
    const start = maxDate(month, from);
    const end = minDate(monthEnd(month), to);
    const of = days(start, end);
    const parts = segments
      .map(s => ({ fee: toMinor(s.monthlyFee), days: days(maxDate(s.from, start), minDate(s.to ?? end, end)) }))
      .filter(p => p.days > 0);
    const used = Math.min(
      parts.reduce((total, p) => total + p.days, 0),
      of
    );
    if (!used) continue;
    const fee = parts.reduce((total, p) => total + p.fee * p.days, 0) / parts.reduce((t, p) => t + p.days, 0);
    const factor =
      used >= of
        ? 1
        : { FULL_MONTH: 1, HALF_MONTH: used <= 15 ? 0.5 : 1, DAILY: used / of, NO_CHARGE: 0 }[rule ?? "FULL_MONTH"];
    months.push({ month: month.slice(0, 7), days: used, of, minor: Math.round(fee * factor) });
  }
  return { minor: months.reduce((total, m) => total + m.minor, 0), months };
};
