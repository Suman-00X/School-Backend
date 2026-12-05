/* Data migration (dev/demo): one sign-in for every built-in employee role the school has no
   account for yet, so each role can be tried in the web app.

     node scripts/data-migrations/0002_role_test_accounts.js                 # school DEMO
     node scripts/data-migrations/0002_role_test_accounts.js --school DEMO --password Demo12345

   Accounts are created through the public API as the school's administrator (POST /users/staff),
   named "Test <Role>", with emails test.<role>@demo.example on a reserved domain (no mail can
   reach a real inbox), and get the same password as the 0001 roster. Re-running skips roles that
   already have an account. Refused in production. */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    school: { type: "string", default: "DEMO" },
    password: { type: "string", default: "Demo12345" },
    domain: { type: "string", default: "demo.example" }
  }
});

const fail = message => {
  console.error(`0002_role_test_accounts: ${message}`);
  process.exit(1);
};
if (process.env.NODE_ENV === "production") fail("refused in production: demo data does not belong there");
if (!args.domain.endsWith(".example")) fail("--domain must end in .example, so no mail can reach a real inbox");

/* Nothing may email or text the fictional people */
Object.assign(process.env, { LOG_LEVEL: "warn", EMAIL_DRIVER: "memory", SMS_DRIVER: "memory" });

const { and, asc, eq, isNull, like } = await import("drizzle-orm");
const { startInfrastructure, stopInfrastructure } = await import("../../src/bootstrap.js");
const postgres = await import("../../src/common/database/postgres.js");
const { runInTenant } = await import("../../src/common/tenancy/context.js");
const { findTenantByCode } = await import("../../src/common/tenancy/tenant.service.js");
const { signAccessToken } = await import("../../src/common/auth/authenticate.middleware.js");
const { hashPassword } = await import("../../src/common/crypto/password.js");
const { users } = await import("../../src/database.schema.js");

const ROLES = [
  ["PRINCIPAL", "Principal"],
  ["ACCOUNTANT", "Accountant"],
  ["STAFF", "Office"],
  ["HR_MANAGER", "HR Manager"],
  ["LIBRARIAN", "Librarian"],
  ["TRANSPORT_MANAGER", "Transport Manager"],
  ["HOSTEL_MANAGER", "Hostel Manager"],
  ["INVENTORY_MANAGER", "Inventory Manager"],
  ["HELPDESK_MANAGER", "Helpdesk Manager"]
];

let server;
try {
  await startInfrastructure();
  const tenant = await findTenantByCode(args.school);
  if (!tenant) fail(`no school with code ${args.school}`);
  const inSchool = work => runInTenant(tenant.id, work);

  const [admin] = await inSchool(() =>
    postgres.db.select().from(users).where(eq(users.role, "ADMIN")).orderBy(asc(users.createdAt)).limit(1)
  );
  if (!admin) fail(`${args.school} has no administrator to act as`);

  const { default: app } = await import("../../src/app.js");
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const sessionId = randomUUID();

  for (const [role, label] of ROLES) {
    const existing = await inSchool(() =>
      postgres.db.select({ id: users.id }).from(users).where(eq(users.role, role)).limit(1)
    );
    if (existing.length) {
      console.log(`· ${role}: already has an account, skipped`);
      continue;
    }
    const email = `test.${role.toLowerCase().replace(/_/g, ".")}@${args.domain}`;
    const token = signAccessToken({ userId: admin.id, tenantId: tenant.id, role: admin.role, sessionId });
    const response = await fetch(`${baseUrl}/users/staff`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "idempotency-key": randomUUID()
      },
      body: JSON.stringify({ role, user: { firstName: "Test", lastName: label, email } })
    });
    const json = await response.json().catch(() => null);
    if (!response.ok)
      fail(`POST /users/staff (${role}) -> ${response.status}: ${json?.message ?? response.statusText}`);
    console.log(`· ${role}: ${email}`);
  }

  /* The same password as the 0001 roster, for accounts that have none yet (no invitation inbox) */
  const passwordHash = await hashPassword(args.password);
  const updated = await inSchool(() =>
    postgres.db
      .update(users)
      .set({ passwordHash })
      .where(and(like(users.email, `test.%@${args.domain}`), isNull(users.passwordHash)))
      .returning({ id: users.id })
  );
  const { accountDirectory } = await import("../../src/modules/users/accounts/index.js");
  await accountDirectory.rebuild(tenant.id);
  console.log(`· password set on ${updated.length} accounts; sign-in directory rebuilt`);
} finally {
  server?.close();
  await stopInfrastructure();
}
