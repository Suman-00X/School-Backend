/* Used by scripts/backup-drill.js only, on its own throwaway servers: creates the platform
   registry and the drill's schools through the product's own provisioning code, gives each
   an admin who can sign in, some data and some uploaded files.

     node scripts/lib/backup/drill-seed.js --schools DRA,DRB --own DRC=<postgres url> [--demo DRA]

   --demo fills that school through the API with the full demo data set (every module). */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    schools: { type: "string", default: "" },
    own: { type: "string", multiple: true, default: [] },
    demo: { type: "string" },
    password: { type: "string", default: "Drill12345" }
  }
});
if (!process.env.DRILL_RUN) throw new Error("drill-seed.js is run by scripts/backup-drill.js only");

const { startInfrastructure, stopInfrastructure } = await import("../../../src/bootstrap.js");
const postgres = await import("../../../src/common/database/postgres.js");
const { runInTenant } = await import("../../../src/common/tenancy/context.js");
const { migratePlatformDatabase, provisionTenant } = await import("../../../src/common/tenancy/provisioning.js");
const { hashPassword } = await import("../../../src/common/crypto/password.js");
const { users } = await import("../../../src/database.schema.js");
const { accountDirectory } = await import("../../../src/modules/users/accounts/index.js");
const { default: env } = await import("../../../src/common/config/env.config.js");

const schools = [
  ...args.schools
    .split(",")
    .filter(Boolean)
    .map(code => ({ code })),
  ...args.own.map(entry => {
    const [code, ...url] = entry.split("=");
    return { code, databaseUrl: url.join("=") };
  })
];

await startInfrastructure({ runJobs: false });
let server;
try {
  await migratePlatformDatabase();
  const passwordHash = await hashPassword(args.password);
  for (const school of schools) {
    const { profile } = await provisionTenant({
      code: school.code,
      name: `Drill School ${school.code}`,
      databaseUrl: school.databaseUrl
    });
    const domain = `${school.code.toLowerCase()}.example`;
    /* The demo data set creates its own staff; elsewhere a few accounts */
    const names = args.demo === school.code ? ["Asha"] : ["Asha", "Ravi", "Meena"];
    await runInTenant(profile.id, () =>
      postgres.db.insert(users).values(
        names.map((firstName, i) => ({
          tenantId: profile.id,
          firstName,
          lastName: school.code,
          email: i === 0 ? `admin@${domain}` : `${firstName.toLowerCase()}@${domain}`,
          role: i === 0 ? "ADMIN" : "STAFF",
          passwordHash
        }))
      )
    );
    await accountDirectory.rebuild(profile.id);

    /* Uploaded files, laid out as the storage driver does (<tenantId>/...) */
    const dir = path.join(env.storage.localDir, profile.id, "student", "drill");
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 1; i <= 3; i += 1) fs.writeFileSync(path.join(dir, `doc-${i}.txt`), `${school.code} document ${i}\n`);

    if (args.demo === school.code) {
      const { seedDemoSchool } = await import("../demo-school/seed.js");
      const { default: app } = await import("../../../src/app.js");
      server = app.listen(0, "127.0.0.1");
      await new Promise(resolve => server.once("listening", resolve));
      console.log(`Seeding ${school.code} with the demo data set through the API…`);
      await seedDemoSchool({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        schoolCode: school.code,
        adminEmail: `admin@${domain}`,
        password: args.password,
        domain
      });
      server.close();
      server = null;
    }
    console.log(`Provisioned ${school.code}${school.databaseUrl ? " (own database)" : ""}`);
  }
} finally {
  server?.close();
  await stopInfrastructure();
}
process.exit(0);
