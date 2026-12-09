/* System admin CLI: an account for the admin console (/adminConsole in the web app), where
   the platform's owners onboard schools (tenants) with their first administrator and modules.

     npm run platform:admin -- --email owner@example.com --name "Asha Rao"
     npm run platform:admin -- --email owner@example.com --reset-2fa     # lost authenticator app
     npm run platform:admin -- --email owner@example.com --disable
     npm run platform:admin -- --email owner@example.com --enable      # a disabled admin, back on

   A new admin gets a strong generated password, printed once (or the one in the
   SYSTEM_ADMIN_PASSWORD environment variable: never on the command line, where it would stay in
   the shell history and the process list). Run it again for an existing email to set a new
   password (this also signs that admin out everywhere). A disabled admin is refused unless
   --enable is given: re-running the command never switches someone back on by accident.
   Every system admin sets up an authenticator app (TOTP) at the first sign-in; --reset-2fa
   makes them set up a new one. Every change is written to the platform audit trail. Runs the platform migrations first (safe to repeat). */
import { randomBytes } from "node:crypto";
import os from "node:os";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    "reset-2fa": { type: "boolean", default: false },
    disable: { type: "boolean", default: false },
    enable: { type: "boolean", default: false }
  }
});

const fail = message => {
  console.error(`create-system-admin: ${message}`);
  process.exit(1);
};

if ([args["reset-2fa"], args.disable, args.enable].filter(Boolean).length > 1) {
  fail("use only one of --reset-2fa, --disable and --enable");
}
const email = args.email?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail("--email must be an email address");
const given = process.env.SYSTEM_ADMIN_PASSWORD;
if (given !== undefined && (given.length < 12 || given.length > 128)) {
  fail("SYSTEM_ADMIN_PASSWORD must be 12-128 characters");
}

const { initPostgres, closePostgres } = await import("../src/common/database/postgres.js");
const { migratePlatformDatabase } = await import("../src/common/tenancy/provisioning.js");
const { systemAdminService, platformAudit } = await import("../src/modules/platform/index.js");
const schema = await import("../src/database.schema.js");

/* The operator running the script, as the audit trail names it */
const actor = { cli: `${os.userInfo().username}@${os.hostname()}` };
const audit = (action, admin) =>
  platformAudit.record({ actor, action, details: { systemAdminId: admin.id, email: admin.email } });

initPostgres(schema);
try {
  await migratePlatformDatabase();
  if (args["reset-2fa"] || args.disable) {
    const admin = args.disable
      ? await systemAdminService.disable(email)
      : await systemAdminService.resetTwoFactor(email);
    if (!admin) fail(`No system admin with email ${email}`);
    await audit(args.disable ? "system-admin.disable" : "system-admin.reset-2fa", admin);
    console.log(
      args.disable
        ? `System admin ${admin.name} <${admin.email}> disabled; every session ended`
        : `Authenticator app reset for ${admin.name} <${admin.email}>: they set up a new one at the next sign-in`
    );
  } else {
    const password = given ?? randomBytes(18).toString("base64url");
    const existing = await systemAdminService
      .setPassword(email, password, { enable: args.enable })
      .catch(error => fail(error.message));
    if (existing) {
      if (existing.reEnabled) await audit("system-admin.enable", existing);
      await audit("system-admin.password", existing);
      console.log(
        existing.reEnabled
          ? `System admin ${existing.name} <${existing.email}> enabled again, with a new password`
          : `Password set for system admin ${existing.name} <${existing.email}>`
      );
    } else if (args.enable) {
      fail(`No system admin with email ${email}`);
    } else {
      if (!args.name?.trim()) fail("--name is required for a new system admin");
      const admin = await systemAdminService.create({ name: args.name.trim(), email, password });
      await audit("system-admin.create", admin);
      console.log(`System admin created: ${admin.name} <${admin.email}>, id ${admin.id}`);
    }
    if (given === undefined) console.log(`Password (shown once): ${password}`);
    console.log("Sign in at <web app>/adminConsole and set up an authenticator app there");
  }
} finally {
  await closePostgres();
}
