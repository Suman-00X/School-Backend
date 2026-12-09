/* The test clock (AUD-090). The suites build one fixed school year, 2026-27 (1 Jun 2026 to
   31 Mar 2027, test/suites/03-academics.suite.js), and mix its literal dates with "today":
   registers taken today, leave from next Monday, a year that may not be archived before it
   ends. So "today" must fall inside that year, on the same kind of day, whenever the suite runs.

   The e2e process (test, harness and API: one process) therefore runs on a shifted clock:
   Date and Date.now() are moved by a fixed offset, time keeps flowing, timers are untouched.

     TEST_TODAY=2027-04-15   run as if today were that day (IST; the time of day is kept)
     TEST_TODAY=real         the machine's clock, unshifted
     (unset)                 the machine's clock while its date lies in the test window
                             (WINDOW below), else DEFAULT_DAY

   The databases keep the machine's clock (SQL now()/current_date). The app takes "today" and
   every timestamp it compares from JavaScript; the few SQL clock reads (outbox, idempotency,
   directory, library and invoice reminders) compare SQL times with SQL times, so a shift of
   a few months is harmless. `npm run test:e2e -- --today 2027-04-15` runs the suites so. */

const RealDate = globalThis.Date;
const DAY = 86_400_000;
const IST = 5.5 * 3_600_000;

/* The days the suites are written for: inside 2026-27, after the literal dates they treat as
   past (the latest is in early November), and early enough for "a few weeks ahead" to stay in
   the year. */
export const WINDOW = { from: "2026-11-15", to: "2027-02-28" };
/* A Wednesday: a working day, so the "today" tests (registers, substitutions) always run */
export const DEFAULT_DAY = "2026-12-09";

const istDay = ms => new RealDate(ms + IST).toISOString().slice(0, 10);
const realToday = istDay(RealDate.now());

const chooseDay = () => {
  const wanted = (process.env.TEST_TODAY ?? "").trim();
  if (wanted === "real") return null;
  if (wanted) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(wanted) || Number.isNaN(RealDate.parse(wanted)))
      throw new Error(`TEST_TODAY must be a date (YYYY-MM-DD) or "real", not "${wanted}"`);
    return wanted;
  }
  return realToday >= WINDOW.from && realToday <= WINDOW.to ? null : DEFAULT_DAY;
};

const day = chooseDay();
/* Whole days only: the time of day stays the machine's */
export const offsetMs = day ? RealDate.parse(day) - RealDate.parse(realToday) : 0;
export const testToday = day ?? realToday;

if (offsetMs) {
  const shiftedNow = () => RealDate.now() + offsetMs;
  /* A Proxy keeps everything else of Date (parse, UTC, prototype, instanceof for dates made
     anywhere) as it is */
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return Reflect.construct(target, args.length ? args : [shiftedNow()], newTarget);
    },
    apply() {
      return new RealDate(shiftedNow()).toString();
    },
    get(target, key, receiver) {
      if (key === "now") return shiftedNow;
      return Reflect.get(target, key, receiver);
    }
  });
}

export const clockNote = () =>
  offsetMs ? `Test clock: today is ${testToday} (machine: ${realToday}; TEST_TODAY=real for the machine's)` : null;

/* `days` days after the test clock's today (IST), as YYYY-MM-DD */
export const daysFromToday = days => istDay(globalThis.Date.now() + days * DAY);
