/* Display formatting shared by every module (AUD-150): one way to write a person's name,
   a count and an amount. Callers that want another fallback add it: `fullName(user) || null`,
   `fullName(user) || "Someone"`. */

import { dateIn } from "./date.util.js";

/* { firstName: "Asha", lastName: "Rao" } -> "Asha Rao"; "" when there is no person */
export const fullName = person => [person?.firstName, person?.lastName].filter(Boolean).join(" ");

/* With the middle name, as on certificates and government returns: "Asha Devi Rao" */
export const fullNameWithMiddle = person =>
  [person?.firstName, person?.middleName, person?.lastName].filter(Boolean).join(" ");

/* A printed field: "-" when there is no value */
export const dash = value => (value === null || value === undefined || value === "" ? "-" : String(value));

/* plural(1, "book") -> "1 book", plural(3, "book") -> "3 books", plural(2, "child", "children") */
export const plural = (count, noun, nouns = `${noun}s`) => `${count} ${count === 1 ? noun : nouns}`;

/* An amount without the school's settings: "₹11,66,900.00" (Indian grouping). Where the school
   is known, use schoolFormatter(tenant).money (below), which follows its number grouping. The
   PDFs embed Unicode fonts (common/export/fonts.js), so currency symbols print. */
export const formatMoney = (amount, currency) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: currency ?? "INR" }).format(Number(amount ?? 0));

/* An amount with two decimals and no grouping, for audit summaries and plain text: 12 -> "12.00" */
export const amountText = amount => Number(amount ?? 0).toFixed(2);

/* ---- The school's formats (D-90) ----
   Amounts and times follow the school's settings (number grouping, 12- or 24-hour clock,
   currency); dates read one way everywhere, "9 Dec 2026", in the school's time zone. Month
   names are written out here rather than taken from Intl, whose "en-GB"/"en-IN" now say
   "Sept". Build one with schoolFormatter(tenant) (or tenant.service.js schoolFormat). */

export const TIME_FORMATS = ["12_HOUR", "24_HOUR"];
export const NUMBER_GROUPINGS = ["INDIAN", "INTERNATIONAL"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];

/* Countries whose clocks commonly read 12-hour; elsewhere a new school starts on 24-hour
   (migration 0080 gave existing schools the same) */
const TWELVE_HOUR_COUNTRIES = new Set([
  "IN",
  "US",
  "CA",
  "AU",
  "NZ",
  "PH",
  "PK",
  "BD",
  "NP",
  "LK",
  "EG",
  "SA",
  "AE",
  "MY"
]);

/* A new school's defaults from its country: India 12-hour with Indian grouping (1,74,840.64) */
export const defaultTimeFormat = (country = "IN") =>
  TWELVE_HOUR_COUNTRIES.has(String(country).toUpperCase()) ? "12_HOUR" : "24_HOUR";
export const defaultNumberGrouping = (country = "IN") =>
  String(country).toUpperCase() === "IN" ? "INDIAN" : "INTERNATIONAL";

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_OF_DAY = /^(\d{1,2}):(\d{2})(:\d{2}(\.\d+)?)?$/;
const pad = n => String(n).padStart(2, "0");

/* "2026-12-09" -> "9 Dec 2026" (a calendar date: never shifted by a time zone) */
export const formatDay = day => {
  const [year, month, date] = String(day).split("-").map(Number);
  return MONTHS[month - 1] && date ? `${date} ${MONTHS[month - 1]} ${year}` : String(day);
};

/* Calendar dates written in prose become "9 Dec 2026"; codes and timestamps that only
   contain one ("REC-2026-12-0001", "2026-12-09T10:00:00Z", "export-2026-12-09.tar.gz") stay */
const PROSE_DATE = /(?<![\w./:-])(\d{4}-\d{2}-\d{2})(?![\w-]|\.\w)/g;
export const readableDates = text =>
  typeof text === "string" ? text.replace(PROSE_DATE, (_, day) => formatDay(day)) : text;

/* The hours and minutes of an instant in a time zone */
const clockOf = (timeZone, instant) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(instant))
      .map(part => [part.type, part.value])
  );
  return [Number(parts.hour), Number(parts.minute)];
};

const clockText = (hours, minutes, timeFormat) =>
  timeFormat === "24_HOUR"
    ? `${pad(hours)}:${pad(minutes)}`
    : `${hours % 12 || 12}:${pad(minutes)} ${hours < 12 ? "AM" : "PM"}`;

const isInstant = value => value instanceof Date || (typeof value === "string" && !Number.isNaN(Date.parse(value)));

/* tenant: the school's profile ({ timezone, currency, country, timeFormat, numberGrouping });
   anything missing takes India's defaults */
export const schoolFormatter = (tenant = {}) => {
  const timeZone = tenant?.timezone || "Asia/Kolkata";
  const currency = tenant?.currency || "INR";
  const country = tenant?.country || "IN";
  const timeFormat = tenant?.timeFormat || defaultTimeFormat(country);
  const numberGrouping = tenant?.numberGrouping || defaultNumberGrouping(country);
  const locale = numberGrouping === "INTERNATIONAL" ? "en-US" : "en-IN";
  const plain = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  let currencyFormat;
  try {
    currencyFormat = new Intl.NumberFormat(locale, { style: "currency", currency });
  } catch {
    currencyFormat = null;
  }

  /* A calendar date as it is; an instant as the date it was in the school */
  const date = value => {
    if (value === null || value === undefined || value === "") return "";
    if (typeof value === "string" && CALENDAR_DATE.test(value)) return formatDay(value);
    return isInstant(value) ? formatDay(dateIn(timeZone, value)) : String(value);
  };

  /* A time of day ("14:30:00") or an instant, on the school's clock: "2:30 PM" / "14:30" */
  const time = value => {
    if (value === null || value === undefined || value === "") return "";
    const match = typeof value === "string" ? TIME_OF_DAY.exec(value) : null;
    if (match) return clockText(Number(match[1]), Number(match[2]), timeFormat);
    return isInstant(value) ? clockText(...clockOf(timeZone, value), timeFormat) : String(value);
  };

  return {
    timeZone,
    currency,
    timeFormat,
    numberGrouping,
    date,
    time,
    /* "9 Dec 2026, 2:30 PM" */
    dateTime: value => (value === null || value === undefined || value === "" ? "" : `${date(value)}, ${time(value)}`),
    /* "2026-12" (or a date in it) -> "December 2026" */
    month: value => {
      const [year, month] = String(value ?? "")
        .split("-")
        .map(Number);
      return LONG_MONTHS[month - 1] ? `${LONG_MONTHS[month - 1]} ${year}` : String(value ?? "");
    },
    /* "₹1,74,840.64" (Indian) or "₹174,840.64" (international) */
    money: amount =>
      currencyFormat
        ? currencyFormat.format(Number(amount ?? 0))
        : `${currency} ${Number(amount ?? 0).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    /* In an SMS or WhatsApp template variable: plain characters ("Rs 1,500"), as a "₹" would
       make the SMS a Unicode one (fewer characters per part) */
    plainMoney: amount => `${currency === "INR" ? "Rs" : currency} ${plain.format(Number(amount ?? 0))}`,
    /* A count or measure with the school's grouping, up to `decimals` places: 174840 -> "1,74,840" */
    number: (value, decimals = 2) =>
      new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(Number(value ?? 0))
  };
};
