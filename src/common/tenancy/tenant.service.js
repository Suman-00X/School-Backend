import { eq } from "drizzle-orm";
import { cache } from "../cache/cache.js";
import { db } from "../database/postgres.js";
import { tenants } from "../database/platform.schema.js";
import { timeIn, todayIn } from "../utils/date.util.js";
import { schoolFormatter } from "../utils/format.util.js";
import { platformDb, refreshTenantRecord, runInTenant, tenantRecord, tenantRecordByCode } from "./context.js";
import { platformTenants } from "./registry.schema.js";

const TTL_SECONDS = 300;
const key = tenantId => `tenant:${tenantId}:profile`;

/* The school's profile (time zone, currency…), cached for 5 minutes */
export const getTenant = tenantId =>
  cache.wrap(key(tenantId), TTL_SECONDS, async () => {
    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return tenant ?? null;
  });

/* For sign-in (no school context yet): an active school by its code or id, from the
   platform registry -> { id, code, name } or null */
const signInView = record =>
  record?.status === "ACTIVE" ? { id: record.id, code: record.code, name: record.name } : null;

export const findTenantByCode = async code => signInView(await tenantRecordByCode(code));

export const findTenantById = async id => signInView(await tenantRecord(id));

/* For sign-in only: active or suspended (a right password in a suspended school is told so)
   -> { id, code, name, status } or null */
const signInCandidate = record =>
  record && ["ACTIVE", "SUSPENDED"].includes(record.status)
    ? { id: record.id, code: record.code, name: record.name, status: record.status }
    : null;

export const signInSchoolByCode = async code => signInCandidate(await tenantRecordByCode(code));

export const signInSchoolById = async id => signInCandidate(await tenantRecord(id));

export const invalidateTenant = tenantId => cache.del(key(tenantId));

/* Update the school's profile and drop the cached copy; the registry keeps its name */
export const updateTenant = async (tenantId, changes) => {
  const [tenant] = await db.update(tenants).set(changes).where(eq(tenants.id, tenantId)).returning();
  await invalidateTenant(tenantId);
  if (tenant && changes.name) {
    await platformDb().update(platformTenants).set({ name: tenant.name }).where(eq(platformTenants.id, tenantId));
    await refreshTenantRecord(tenantId);
  }
  return tenant ?? null;
};

/* The school's IANA time zone, from outside its context (schedules): the cached profile, read
   from the school's database when it is not cached */
export const tenantTimeZone = async tenantId =>
  ((await cache.get(key(tenantId))) ?? (await runInTenant(tenantId, () => getTenant(tenantId))))?.timezone;

/* Today's date in the school's time zone */
export const tenantToday = async tenantId => todayIn((await getTenant(tenantId))?.timezone ?? "UTC");

/* Today's date and the time now in the school's time zone -> { date, time: "09:05:00" } */
export const tenantNow = async tenantId => {
  const timeZone = (await getTenant(tenantId))?.timezone ?? "UTC";
  return { date: todayIn(timeZone), time: timeIn(timeZone) };
};

/* The school's formats (dates in its time zone, its currency, clock and number grouping):
   const format = await schoolFormat(ctx.tenantId); format.money(36) -> "₹36.00" */
export const schoolFormat = async tenantId => schoolFormatter((await getTenant(tenantId)) ?? {});

/* Valid IANA time zone? */
export const isTimeZone = value => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};
