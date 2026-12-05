/* Calendar-date helpers for "YYYY-MM-DD" strings, and the date/time it is in a school's time zone (the *In helpers) */

/* "2026-06-01" or a Date -> "26" */
export const toYearYY = value => {
  const year = typeof value === "string" ? value.slice(0, 4) : String(new Date(value).getUTCFullYear());
  return year.slice(-2);
};

const parse = dateString => new Date(`${dateString}T00:00:00Z`);
const format = date => date.toISOString().slice(0, 10);

/* The calendar date of an instant in a time zone: dateIn("Asia/Kolkata", payment.paidAt) -> "2026-10-16" */
export const dateIn = (timeZone = "UTC", instant = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(instant)
  );

/* Noon of a calendar date in a time zone, as an instant: noonIn("Asia/Kolkata", "2026-10-16")
   -> 2026-10-16T06:30:00Z. A back-dated payment stored this way keeps its date in every
   time zone report (midnight UTC would be the day before west of Greenwich). */
export const noonIn = (timeZone = "UTC", day) => {
  const guess = new Date(`${day}T12:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    })
      .formatToParts(guess)
      .map(part => [part.type, part.value])
  );
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return new Date(2 * guess.getTime() - shown);
};

/* Today's date in a time zone, e.g. todayIn("Asia/Kolkata") -> "2026-10-16" */
export const todayIn = (timeZone = "UTC") => dateIn(timeZone);

/* The hour (0–23) it is now in a time zone */
export const hourIn = (timeZone = "UTC") =>
  Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(new Date()));

/* The time it is now in a time zone, e.g. "09:05:00" (comparable with Postgres time columns) */
export const timeIn = (timeZone = "UTC") =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).format(new Date());

/* 0 = Sunday … 6 = Saturday */
export const dayOfWeek = dateString => parse(dateString).getUTCDay();

/* ISO weekday: 1 = Monday … 7 = Sunday */
export const isoWeekday = dateString => dayOfWeek(dateString) || 7;

export const addDays = (dateString, days) => {
  const date = parse(dateString);
  date.setUTCDate(date.getUTCDate() + days);
  return format(date);
};

/* Every date from `from` to `to`, inclusive */
export const eachDay = (from, to) => {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
};

/* The same day `months` later, clamped to the month's end: addMonths("2026-01-31", 1) -> "2026-02-28" */
export const addMonths = (dateString, months) => {
  const [year, month, day] = dateString.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return format(target);
};

export const daysBetween = (from, to) => Math.round((parse(to) - parse(from)) / 86_400_000);

export const maxDate = (a, b) => (a > b ? a : b);
export const minDate = (a, b) => (a < b ? a : b);

/* Times of day as Postgres "time" columns hold them: "09:30" -> "09:30:00" (other values as they are) */
export const toTime = value => (value && value.length === 5 ? `${value}:00` : value);

/* "07:30:00" -> "07:30"; "" when there is no time */
export const hhmm = time => (time ? String(time).slice(0, 5) : "");
