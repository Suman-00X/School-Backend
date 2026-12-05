import pg from "pg";
import { h, tokenFor } from "./harness.js";

/* A third school, filled through the API with the demo dataset (scripts/lib/demo-school):
   every kind of account, two sections per class, families with siblings, fees, payments,
   marks, attendance, homework, library, transport, hostel and payroll. The access, family,
   isolation and teacher-scope suites (60-63) run on it, so they test against real records
   that the code under test did not choose, and they do not depend on the earlier suites.

   Built once per run (about a minute) and shared: `await seededSchool()`. */
export const SEED_CODE = "SEED";
const PASSWORD = "Seed12345";
const DOMAIN = "seed.example";

/* One plain account per built-in employee role: no operator role, no ownership, so what it
   reaches is its role alone (the demo's office account holds operator roles) */
const PLAIN_ROLES = [
  "PRINCIPAL",
  "ACCOUNTANT",
  "STAFF",
  "HR_MANAGER",
  "LIBRARIAN",
  "TRANSPORT_MANAGER",
  "HOSTEL_MANAGER",
  "INVENTORY_MANAGER",
  "HELPDESK_MANAGER"
];

let built = null;
export const seededSchool = () => (built ??= build());

const json = async (method, path, token, body) => {
  const response = await fetch(`${h.base}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const parsed = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${JSON.stringify(parsed)}`);
  return parsed;
};

const build = async () => {
  const started = Date.now();
  const provisioning = await import("../../src/common/tenancy/provisioning.js");
  const { runInTenant } = await import("../../src/common/tenancy/context.js");
  const { db } = await import("../../src/common/database/postgres.js");
  const { hashPassword } = await import("../../src/common/crypto/password.js");
  const { schoolAdminUrl } = await import("../../src/common/tenancy/adminUrls.js");
  const { seedDemoSchool } = await import("../../scripts/lib/demo-school/seed.js");

  const { profile: tenant, record } = await provisioning.provisionTenant({ code: SEED_CODE, name: "Seeded School" });
  const adminEmail = `admin@${DOMAIN}`;
  const [admin] = await runInTenant(tenant.id, async () =>
    db
      .insert(h.schema.users)
      .values({
        tenantId: tenant.id,
        firstName: "Sita",
        lastName: "Admin",
        email: adminEmail,
        role: "ADMIN",
        passwordHash: await hashPassword(PASSWORD)
      })
      .returning()
  );
  await h.modules.accountDirectory.rebuild(tenant.id);

  const result = await seedDemoSchool({
    baseUrl: h.base,
    schoolCode: SEED_CODE,
    adminEmail,
    password: PASSWORD,
    domain: DOMAIN
  });

  const token = (userId, role) => tokenFor(userId, role, tenant.id);
  const adminToken = token(admin.id, "ADMIN");

  /* Plain accounts, one per employee role */
  const plain = { ADMIN: { userId: admin.id, role: "ADMIN", token: adminToken } };
  for (const role of PLAIN_ROLES) {
    const key = role.toLowerCase().replace(/_/g, "-");
    const res = await json("POST", "/users/staff", adminToken, {
      role,
      user: { firstName: "Plain", lastName: role.replace(/_/g, " "), email: `plain-${key}@${DOMAIN}` }
    });
    plain[role] = { userId: res.data.userId, role, token: token(res.data.userId, role) };
  }

  const accounts = result.accounts.map(account => ({ ...account, token: token(account.userId, account.role) }));
  const pool = new pg.Pool({ connectionString: schoolAdminUrl(record), max: 2 });
  return {
    tenant,
    record,
    pool,
    password: PASSWORD,
    domain: DOMAIN,
    adminToken,
    plain,
    accounts,
    academicYear: result.academicYear,
    token,
    /* GET/POST… in this school, returning the parsed body (throws on a non-2xx answer) */
    api: (method, path, as = adminToken, body) => json(method, path, as, body),
    seededInMs: Date.now() - started
  };
};

export const closeSeededSchool = async () => {
  if (!built) return;
  const school = await built.catch(() => null);
  await school?.pool.end();
};
