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
