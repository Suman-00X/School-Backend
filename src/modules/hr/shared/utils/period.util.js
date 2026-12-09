import { daysBetween } from "../../../../common/utils/date.util.js";

const pad2 = n => String(n).padStart(2, "0");

/* "2026-09" -> { month, start: "2026-09-01", end: "2026-09-30", days: 30 } */
export const monthBounds = month => {
  const [year, monthNumber] = month.split("-").map(Number);
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { month, start: `${month}-01`, end: `${month}-${pad2(days)}`, days };
};

/* "2026-09-14" -> "2026-09" */
export const monthOf = date => date.slice(0, 7);

/* "2026-09" -> "September 2026" */
export const monthLabel = month =>
  new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`)
  );

/* "2026-11", +1 -> "2026-12"; "2026-01", -1 -> "2025-12" */
export const addMonths = (month, count) => {
  const [year, monthNumber] = month.split("-").map(Number);
  const index = year * 12 + monthNumber - 1 + count;
  return `${Math.floor(index / 12)}-${pad2((index % 12) + 1)}`;
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* "2026-09" -> "Sep 2026" */
export const shortMonthLabel = month => `${SHORT_MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/* "2026-09", "2026-11" -> "Sep 2026–Nov 2026"; one month: "Sep 2026" */
export const monthRangeLabel = (from, to) =>
  from === to ? shortMonthLabel(from) : `${shortMonthLabel(from)}–${shortMonthLabel(to)}`;

/* Inclusive number of calendar days in [from, to] */
export const spanDays = (from, to) => daysBetween(from, to) + 1;
