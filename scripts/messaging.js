/* The platform owner's messaging tools (AUD-033): messages sent per school and channel, and
   the monthly limits. Usage and limits live in the platform database; a school's
   administrators see their own under Communication > Messaging > Usage.

     npm run messaging:usage                          # this month, every school
     npm run messaging:usage -- --month 2026-11       # another month
     npm run messaging:limit -- --code GVS --channel SMS --cap 5000
     npm run messaging:limit -- --code GVS --channel SMS --cap none   # remove the limit
     npm run messaging:limit -- --code GVS            # show the school's limits

   Channels: SMS, WHATSAPP, EMAIL. A school past its limit sends nothing more on that channel
   until the next month (deliveries are SKIPPED with the reason; its administrators are told
   once); sign-in codes are counted but never stopped. Months follow each school's time zone. */
import { parseArgs } from "node:util";
import { closePostgres, initPostgres } from "../src/common/database/postgres.js";
import { tenantRecordByCode } from "../src/common/tenancy/context.js";
import * as schema from "../src/database.schema.js";
import { platformMessagingRepository as repository } from "../src/modules/communication/messaging/repositories/platformMessaging.repository.js";
import { OUTBOUND_CHANNELS } from "../src/modules/communication/shared/constants/communication.constants.js";

const {
  positionals: [command],
  values: args
} = parseArgs({
  allowPositionals: true,
  options: {
    month: { type: "string" },
    code: { type: "string" },
    channel: { type: "string" },
    cap: { type: "string" }
  }
});

const fail = message => {
  console.error(message);
  process.exit(1);
};

const usage = async () => {
  const month = args.month ?? new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail("--month must be YYYY-MM");
  const rows = await repository.usageForMonth(month);
  const schools = new Map();
  for (const row of rows) {
    const school = schools.get(row.tenantId) ?? { code: row.code, name: row.name, counts: {}, caps: {} };
    school.counts[row.channel] = row.count;
    schools.set(row.tenantId, school);
  }
  for (const [tenantId, school] of schools) school.caps = await repository.capsFor(tenantId);
  console.log(`Messages sent in ${month}`);
  console.log(["School", ...OUTBOUND_CHANNELS].join("\t"));
  const totals = Object.fromEntries(OUTBOUND_CHANNELS.map(channel => [channel, 0]));
  for (const school of schools.values()) {
    const cells = OUTBOUND_CHANNELS.map(channel => {
      const count = school.counts[channel] ?? 0;
      totals[channel] += count;
      const cap = school.caps[channel];
      return cap === undefined ? String(count) : `${count}/${cap}`;
    });
    console.log([`${school.code} ${school.name}`, ...cells].join("\t"));
  }
  console.log(["Total", ...OUTBOUND_CHANNELS.map(channel => String(totals[channel]))].join("\t"));
  if (!schools.size) console.log("(no messages counted)");
};

const limit = async () => {
  if (!args.code) fail("--code <school code> is required");
  const record = await tenantRecordByCode(args.code);
  if (!record) fail(`No school with code ${args.code.toUpperCase()}`);
  if (args.channel || args.cap) {
    const channel = String(args.channel ?? "").toUpperCase();
    if (!OUTBOUND_CHANNELS.includes(channel)) fail(`--channel must be one of ${OUTBOUND_CHANNELS.join(", ")}`);
    const raw = String(args.cap ?? "").toLowerCase();
    const cap = raw === "none" ? null : Number(raw);
    if (cap !== null && !(Number.isInteger(cap) && cap >= 0)) fail("--cap must be a whole number (0 or more) or none");
    await repository.setCap(record.id, channel, cap);
    console.log(
      `${record.code}: ${channel} ${cap === null ? "has no monthly limit now" : `limited to ${cap} message(s) a month`}`
    );
  }
  const caps = await repository.capsFor(record.id);
  console.log(
    `${record.code} limits: ${OUTBOUND_CHANNELS.map(channel => `${channel} ${caps[channel] ?? "none"}`).join(", ")}`
  );
};

const commands = { usage, limit };
if (!commands[command])
  fail("Usage: node scripts/messaging.js usage [--month YYYY-MM] | limit --code X [--channel C --cap N|none]");

initPostgres(schema);
try {
  await commands[command]();
} finally {
  await closePostgres();
}
