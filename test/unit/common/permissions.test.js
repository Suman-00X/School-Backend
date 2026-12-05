/* Permission resolution in the framework (common/auth/{catalogue,authorize.middleware,grants,
   roles}.js, common/tenancy/moduleSwitches.js), without a database: a role's built-in list,
   less what the school's role policy removes, plus what it adds, plus personal grants
   (operator roles, module ownership); self-service permissions follow the role only; and a
   module the school has switched off grants nothing. The resolvers are stubs that read from
   the request context; school registry records are put straight into the in-process cache,
   so the registry database is never asked. The real permission -> module map
   (platform schoolModules.constants.js) decides which modules are switchable.

     node --test test/unit/common/permissions.test.js */
import "./offline-env.js";
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { authorize, definePermissions } from "../../../src/common/auth/authorize.middleware.js";
import {
  defaultLabel,
  findPermission,
  listModules,
  listPermissions,
  titleOf
} from "../../../src/common/auth/catalogue.js";
import {
  grantsOf,
  hasPermission,
  registerGrantsResolver,
  registerRolePolicyResolver,
  rolePolicyOf
} from "../../../src/common/auth/grants.js";
import { ALL_ROLES, ROLES, ROLE_GROUPS } from "../../../src/common/auth/roles.js";
import { cache } from "../../../src/common/cache/cache.js";
import {
  enabledModules,
  moduleFilter,
  moduleOn,
  moduleOnFor,
  permissionFilter,
  permissionOn,
  registerModuleResolver,
  switchOf
} from "../../../src/common/tenancy/moduleSwitches.js";
import { moduleOfPermission } from "../../../src/modules/platform/shared/constants/schoolModules.constants.js";

const { ADMIN, PRINCIPAL, ACCOUNTANT, TEACHER, STUDENT, PARENT, LIBRARIAN, STAFF } = ROLES;

/* ---------- the permissions this file declares (nothing else is loaded) ---------- */

const CLASSES = definePermissions("academics.unitClasses", {
  read: [ADMIN, PRINCIPAL, TEACHER],
  create: [ADMIN],
  archive: { roles: [ADMIN, PRINCIPAL], label: "Archive a class for good" }
});
const MARKS = definePermissions("academics.unitExams.marks", { enter: [ADMIN, TEACHER] });
const INVOICES = definePermissions("finance.unitInvoices", {
  read: [ADMIN, ACCOUNTANT, PRINCIPAL],
  refund: { roles: [ADMIN], adminOnly: true }
});
const FAMILY_FEES = definePermissions("portal.fees.unitOwn", {
  readOwn: { roles: [PARENT, STUDENT], selfService: true }
});
const PROFILE = definePermissions("portal.unitProfile", {
  readOwn: { roles: [TEACHER, STUDENT, PARENT], selfService: true }
});
const BOOKS = definePermissions("library.unitBooks", {
  issue: { roles: [LIBRARIAN], ownerOnly: true },
  read: [LIBRARIAN, TEACHER, STUDENT]
});

/* ---------- request contexts and school registry records ---------- */

let tenants = 0;
/* A school whose registry record is cached: enabledModules null = every module on */
const school = (enabledModulesList = null) => {
  const tenantId = `tenant-${++tenants}`;
  return cache
    .set(`platform:tenant:${tenantId}`, { id: tenantId, enabledModules: enabledModulesList }, 3600)
    .then(() => tenantId);
};
const ALL_ON = await school(null);
/* A fresh context per check: the resolvers' answers are memoised per context */
const ctx = (role, extra = {}) => ({ tenantId: ALL_ON, userId: `user-${role}`, role, ...extra });

const calls = { policy: 0, grants: 0 };

const AppErrorLike = (status, message) => error => {
  assert.equal(error.status, status);
  if (message) assert.equal(error.message, message);
  return true;
};

describe("roles", () => {
  it("lists thirteen roles, each once", () => {
    assert.equal(ALL_ROLES.length, 13);
    assert.equal(new Set(ALL_ROLES).size, 13);
  });

  it("groups employees without the family roles", () => {
    assert.ok(!ROLE_GROUPS.ALL_EMPLOYEES.includes(STUDENT));
    assert.ok(!ROLE_GROUPS.ALL_EMPLOYEES.includes(PARENT));
    assert.ok(ROLE_GROUPS.ALL_EMPLOYEES.includes(TEACHER));
    assert.ok(!ROLE_GROUPS.STAFF_ROLES.includes(TEACHER));
    assert.deepEqual(ROLE_GROUPS.MANAGEMENT, [ADMIN, PRINCIPAL]);
    assert.ok(ROLE_GROUPS.MODULE_MANAGERS.every(role => ROLE_GROUPS.STAFF_ROLES.includes(role)));
  });

  it("is frozen", () => {
    assert.ok(Object.isFrozen(ROLES));
    assert.ok(Object.isFrozen(ROLE_GROUPS));
  });
});

describe("catalogue labels", () => {
  it("builds labels from the resource and the action", () => {
    assert.equal(defaultLabel("routes", "read"), "View routes");
    assert.equal(defaultLabel("resourceAssignments", "manage"), "Manage resource assignments");
    assert.equal(defaultLabel("fees.lateFines", "readOwn"), "View own fees late fines");
    assert.equal(defaultLabel("certificates", "bulkIssue"), "Bulk issue certificates");
  });

  it("titles a module or resource name", () => {
    assert.equal(titleOf("staffAttendance"), "Staff attendance");
    assert.equal(titleOf("hr"), "Hr");
    assert.equal(titleOf("udise2025Export"), "Udise2025 export");
  });
});

describe("definePermissions", () => {
  it("builds frozen entries keyed <module>.<resource>.<action>", () => {
    assert.equal(CLASSES.read.key, "academics.unitClasses.read");
    assert.equal(CLASSES.read.module, "academics");
    assert.equal(CLASSES.read.resource, "unitClasses");
    assert.equal(CLASSES.read.action, "read");
    assert.equal(CLASSES.read.label, "View unit classes");
    assert.ok(Object.isFrozen(CLASSES) && Object.isFrozen(CLASSES.read) && Object.isFrozen(CLASSES.read.roles));
  });

  it("keeps dots inside the resource", () => {
    assert.equal(MARKS.enter.key, "academics.unitExams.marks.enter");
    assert.equal(MARKS.enter.resource, "unitExams.marks");
    assert.equal(MARKS.enter.label, "Enter unit exams marks");
  });

  it("takes a label and flags, which default to false", () => {
    assert.equal(CLASSES.archive.label, "Archive a class for good");
    assert.deepEqual([CLASSES.read.ownerOnly, CLASSES.read.adminOnly, CLASSES.read.selfService], [false, false, false]);
    assert.equal(INVOICES.refund.adminOnly, true);
    assert.equal(BOOKS.issue.ownerOnly, true);
    assert.equal(FAMILY_FEES.readOwn.selfService, true);
  });

  it("copies the role list, so changing the caller's array later changes nothing", () => {
    const roles = [ADMIN];
    const defined = definePermissions("academics.unitCopy", { read: roles });
    roles.push(STUDENT);
    assert.deepEqual(defined.read.roles, [ADMIN]);
  });

  it("registers every entry in the catalogue", () => {
    assert.equal(findPermission("finance.unitInvoices.read"), INVOICES.read);
    assert.equal(findPermission("finance.unitInvoices.nothing"), undefined);
    assert.ok(listPermissions().includes(BOOKS.issue));
  });

  it("lists modules once each, sorted", () => {
    assert.deepEqual(listModules(), ["academics", "finance", "library", "portal"]);
  });

  it("refuses a resource without a module, a role list that is not a list, and unknown roles", () => {
    assert.throws(() => definePermissions("unitNoModule", { read: [ADMIN] }), /must be "<module>.<resource>"/);
    assert.throws(() => definePermissions(".unitEmpty", { read: [ADMIN] }), /must be "<module>.<resource>"/);
    assert.throws(() => definePermissions("academics.unitBad", { read: ADMIN }), /expects a list of roles/);
    assert.throws(() => definePermissions("academics.unitBad2", { read: { label: "x" } }), /expects a list of roles/);
    assert.throws(
      () => definePermissions("academics.unitBad3", { read: [ADMIN, "SUPERUSER"] }),
      /unknown roles SUPERUSER/
    );
  });

  it("refuses the same key declared twice", () => {
    assert.throws(() => definePermissions("academics.unitClasses", { read: [ADMIN] }), /declared twice/);
  });
});

describe("before any resolver is registered", () => {
  it("has no switchable modules and no policies or grants", async () => {
    assert.equal(switchOf(INVOICES.read), null);
    const policy = await rolePolicyOf(ctx(TEACHER));
    assert.equal(policy.removed.size + policy.added.size, 0);
    assert.equal((await grantsOf(ctx(TEACHER))).size, 0);
  });

  it("decides by the role list alone", async () => {
    assert.equal(await hasPermission(ctx(ACCOUNTANT), INVOICES.read), true);
    assert.equal(await hasPermission(ctx(TEACHER), INVOICES.read), false);
  });
});

describe("module switches (moduleSwitches.js)", () => {
  before(() => registerModuleResolver(moduleOfPermission));

  it("moduleOnFor: no module, no record or no list means on", () => {
    assert.equal(moduleOnFor({ enabledModules: [] }, null), true);
    assert.equal(moduleOnFor(null, "finance"), true);
    assert.equal(moduleOnFor({ enabledModules: null }, "finance"), true);
    assert.equal(moduleOnFor({}, "finance"), true);
    assert.equal(moduleOnFor({ enabledModules: ["library"] }, "finance"), false);
    assert.equal(moduleOnFor({ enabledModules: ["library", "finance"] }, "finance"), true);
  });

  it("maps permissions to switchable modules: core modules never switch, extras follow their owner", () => {
    const of = key => moduleOfPermission({ key, module: key.split(".")[0] });
    assert.equal(of("academics.classes.read"), null);
    assert.equal(of("users.students.read"), null);
    assert.equal(of("portal.timetable.read"), null);
    assert.equal(of("finance.invoices.read"), "finance");
    assert.equal(of("library.books.issue"), "library");
    assert.equal(of("portal.fees.readOwn"), "finance");
    assert.equal(of("portal.helpdesk.tickets.create"), "helpdesk");
    assert.equal(of("reports.dashboards.fees"), "finance");
    assert.equal(of("reports.dashboards.attendance"), "reports");
  });

  it("matches the extra 'reports.dashboards.fees' as a bare prefix (no trailing dot)", () => {
    /* Current behaviour: any later key starting "reports.dashboards.fees…" (say feesheet)
       would also switch with finance. Documented, not changed. */
    assert.equal(moduleOfPermission({ key: "reports.dashboards.feesCollected", module: "reports" }), "finance");
  });

  it("enabledModules: the school's list, or null for every module", async () => {
    assert.deepEqual(await enabledModules(await school(["library", "transport"])), ["library", "transport"]);
    assert.equal(await enabledModules(ALL_ON), null);
    assert.equal(await enabledModules(undefined), null);
  });

  it("an unknown school (no registry record) has every module on", async () => {
    const tenantId = "tenant-without-record";
    await cache.set(`platform:tenant:${tenantId}`, null, 3600);
    assert.equal(await enabledModules(tenantId), null);
    assert.equal(await moduleOn(tenantId, "finance"), true);
  });

  it("moduleOn and moduleFilter check a whole module; core modules are always on", async () => {
    const tenantId = await school(["library"]);
    assert.equal(await moduleOn(tenantId, "library"), true);
    assert.equal(await moduleOn(tenantId, "finance"), false);
    assert.equal(await moduleOn(tenantId, "academics"), true);
    assert.equal(await moduleOn(tenantId, "portal"), true);
    const on = await moduleFilter(tenantId);
    assert.deepEqual(["academics", "finance", "library", "hostel", "users"].filter(on), [
      "academics",
      "library",
      "users"
    ]);
  });

  it("permissionFilter keeps a switched-off module's extras out too (family fee page)", async () => {
    const on = await permissionFilter(await school(["library"]));
    assert.deepEqual(
      listPermissions()
        .filter(on)
        .map(p => p.key)
        .filter(key => /unit(Invoices|Own|Books)/.test(key)),
      ["library.unitBooks.issue", "library.unitBooks.read"]
    );
  });

  it("permissionFilter for a school with every module on lets everything through", async () => {
    const on = await permissionFilter(ALL_ON);
    assert.ok(listPermissions().every(on));
  });

  it("permissionOn never reads the registry for an always-on permission or without a school", async () => {
    /* No cached record for this school: reading the registry would need the database */
    const unknown = { tenantId: "tenant-never-cached", role: ADMIN };
    assert.equal(await permissionOn(unknown, CLASSES.read), true);
    assert.equal(await permissionOn({ role: ADMIN }, INVOICES.read), true);
    await assert.rejects(permissionOn(unknown, INVOICES.read), /Tenancy not initialised/);
  });
});

describe("hasPermission (role list + role policy + grants + module switch)", () => {
  before(() => {
    registerModuleResolver(moduleOfPermission);
    registerRolePolicyResolver(context => {
      calls.policy++;
      return context.policy;
    });
    registerGrantsResolver(async context => {
      calls.grants++;
      return context.grants ?? [];
    });
  });

  it("accepts a permission entry or its key, and refuses an unknown key", async () => {
    assert.equal(await hasPermission(ctx(TEACHER), "academics.unitClasses.read"), true);
    assert.equal(await hasPermission(ctx(TEACHER), CLASSES.read), true);
    await assert.rejects(hasPermission(ctx(TEACHER), "academics.unitClasses.fly"), /unknown permission/);
    await assert.rejects(hasPermission(ctx(TEACHER), { roles: [] }), /unknown permission/);
  });

  it("follows the role's built-in list", async () => {
    assert.equal(await hasPermission(ctx(ADMIN), CLASSES.create), true);
    assert.equal(await hasPermission(ctx(TEACHER), CLASSES.create), false);
    assert.equal(await hasPermission(ctx(PARENT), CLASSES.read), false);
  });

  it("a role policy removes a permission from the role", async () => {
    const policy = { removed: [CLASSES.read.key] };
    assert.equal(await hasPermission(ctx(TEACHER, { policy }), CLASSES.read), false);
    assert.equal(await hasPermission(ctx(TEACHER, { policy }), MARKS.enter), true);
  });

  it("a role policy adds a permission the role does not hold", async () => {
    const policy = { added: [CLASSES.archive.key] };
    assert.equal(await hasPermission(ctx(TEACHER, { policy }), CLASSES.archive), true);
    assert.equal(await hasPermission(ctx(TEACHER), CLASSES.archive), false);
  });

  it("an added key only matters for roles outside the list; a removed key only for roles in it", async () => {
    /* ADMIN holds create; adding it again changes nothing. TEACHER does not hold create;
       removing it changes nothing. */
    assert.equal(await hasPermission(ctx(ADMIN, { policy: { added: [CLASSES.create.key] } }), CLASSES.create), true);
    assert.equal(
      await hasPermission(ctx(TEACHER, { policy: { removed: [CLASSES.create.key] } }), CLASSES.create),
      false
    );
  });

  it("a key both removed and added: the role holder loses it, others gain it", async () => {
    const policy = { removed: [CLASSES.archive.key], added: [CLASSES.archive.key] };
    assert.equal(await hasPermission(ctx(PRINCIPAL, { policy }), CLASSES.archive), false);
    assert.equal(await hasPermission(ctx(TEACHER, { policy }), CLASSES.archive), true);
  });

  it("a personal grant gives a permission beyond the role", async () => {
    const grants = [BOOKS.issue.key];
    assert.equal(await hasPermission(ctx(TEACHER, { grants }), BOOKS.issue), true);
    assert.equal(await hasPermission(ctx(TEACHER), BOOKS.issue), false);
  });

  it("a policy never takes away what a grant gives on purpose", async () => {
    const context = ctx(TEACHER, { policy: { removed: [CLASSES.read.key] }, grants: [CLASSES.read.key] });
    assert.equal(await hasPermission(context, CLASSES.read), true);
  });

  it("self-service permissions follow the role only: no policy or grant changes them", async () => {
    const own = PROFILE.readOwn;
    assert.equal(await hasPermission(ctx(TEACHER, { policy: { removed: [own.key] } }), own), true);
    assert.equal(await hasPermission(ctx(STAFF, { policy: { added: [own.key] } }), own), false);
    assert.equal(await hasPermission(ctx(STAFF, { grants: [own.key] }), own), false);
  });

  it("a switched-off module grants nothing: not by role, policy or grant", async () => {
    const tenantId = await school(["library"]);
    const off = role => ({ ...ctx(role), tenantId });
    assert.equal(await hasPermission(off(ACCOUNTANT), INVOICES.read), false);
    assert.equal(
      await hasPermission({ ...off(TEACHER), policy: { added: [INVOICES.read.key] } }, INVOICES.read),
      false
    );
    assert.equal(await hasPermission({ ...off(TEACHER), grants: [INVOICES.read.key] }, INVOICES.read), false);
    /* the family fee page lives in portal but switches with finance */
    assert.equal(await hasPermission(off(PARENT), FAMILY_FEES.readOwn), false);
    /* the library is on; core modules always are */
    assert.equal(await hasPermission(off(LIBRARIAN), BOOKS.issue), true);
    assert.equal(await hasPermission(off(TEACHER), CLASSES.read), true);
  });

  it("the same permissions come back when the module is switched on again", async () => {
    const tenantId = await school(["library", "finance"]);
    assert.equal(await hasPermission({ ...ctx(ACCOUNTANT), tenantId }, INVOICES.read), true);
    assert.equal(await hasPermission({ ...ctx(PARENT), tenantId }, FAMILY_FEES.readOwn), true);
  });

  it("asks the policy resolver once per request context, however many checks", async () => {
    const before = calls.policy;
    const context = ctx(TEACHER, { policy: { removed: [CLASSES.read.key] } });
    await hasPermission(context, CLASSES.read);
    await hasPermission(context, MARKS.enter);
    await hasPermission(context, CLASSES.create);
    assert.equal(calls.policy - before, 1);
    await hasPermission(ctx(TEACHER), CLASSES.read);
    assert.equal(calls.policy - before, 2);
  });

  it("asks for grants only when role and policy say no, and once per context", async () => {
    const before = calls.grants;
    const context = ctx(TEACHER, { grants: [BOOKS.issue.key] });
    await hasPermission(context, CLASSES.read); // role holds it: no grants needed
    assert.equal(calls.grants - before, 0);
    await hasPermission(context, BOOKS.issue);
    await hasPermission(context, CLASSES.create);
    assert.equal(calls.grants - before, 1);
  });

  it("a resolver answering nothing means no changes", async () => {
    assert.equal(await hasPermission(ctx(TEACHER, { policy: undefined }), CLASSES.read), true);
    assert.equal(await hasPermission(ctx(TEACHER, { policy: {} }), CLASSES.create), false);
  });

  it("without a school, a role or a user id the resolvers are not asked", async () => {
    const before = { ...calls };
    const policy = await rolePolicyOf({ userId: "u", role: TEACHER, policy: { added: ["x"] } });
    assert.equal(policy.added.size, 0);
    assert.equal((await rolePolicyOf({ tenantId: ALL_ON, policy: { added: ["x"] } })).added.size, 0);
    assert.equal((await grantsOf({ tenantId: ALL_ON, role: TEACHER, grants: ["x"] })).size, 0);
    assert.deepEqual(calls, before);
  });

  it("no context at all holds nothing (and does not throw)", async () => {
    assert.equal(await hasPermission(null, CLASSES.read), false);
    assert.equal(await hasPermission(undefined, PROFILE.readOwn), false);
  });

  it("computes a teacher's effective permissions in a school without finance", async () => {
    const tenantId = await school(["library"]);
    const teacher = {
      tenantId,
      userId: "teacher-1",
      role: TEACHER,
      policy: { removed: [MARKS.enter.key], added: [CLASSES.archive.key, INVOICES.read.key] },
      grants: [BOOKS.issue.key]
    };
    const effective = [];
    for (const entry of listPermissions()) if (await hasPermission(teacher, entry)) effective.push(entry.key);
    assert.deepEqual(effective.sort(), [
      "academics.unitClasses.archive", // added by the policy
      "academics.unitClasses.read", // role
      "library.unitBooks.issue", // grant (an owner-only key: the grants resolver decides who gets it)
      "library.unitBooks.read", // role
      "portal.unitProfile.readOwn" // self-service, by role
    ]);
  });
});

describe("authorize (route guard)", () => {
  const run = async (permission, context, { refusal, params = { id: "7" } } = {}) => {
    const req = { context, params };
    const res = { locals: {} };
    let nextCalled = false;
    const outcome = await authorize(permission, { refusal })(req, res, () => {
      nextCalled = true;
    }).then(
      () => null,
      error => error
    );
    return { error: outcome, nextCalled, locals: res.locals };
  };

  it("refuses to wrap anything but a declared permission", () => {
    assert.throws(() => authorize(undefined), /expects a permission created with definePermissions/);
    assert.throws(() => authorize({ key: "x" }), /expects a permission/);
    assert.throws(() => authorize("academics.unitClasses.read"), /expects a permission/);
  });

  it("exposes the permission it guards (route manifest, policy snapshot)", () => {
    assert.equal(authorize(CLASSES.read).__permission, CLASSES.read);
  });

  it("calls next for an allowed user and records the permission and params for the audit trail", async () => {
    const { error, nextCalled, locals } = await run(CLASSES.read, ctx(TEACHER));
    assert.equal(error, null);
    assert.equal(nextCalled, true);
    assert.equal(locals.permission, "academics.unitClasses.read");
    assert.deepEqual(locals.params, { id: "7" });
  });

  it("answers 401 without a signed-in context", async () => {
    const { error, nextCalled } = await run(CLASSES.read, undefined);
    assert.ok(AppErrorLike(401, "Authentication required")(error));
    assert.equal(error.code, "UNAUTHORIZED");
    assert.equal(nextCalled, false);
  });

  it("answers 403 with the generic message, or the route's own refusal", async () => {
    const generic = await run(CLASSES.create, ctx(TEACHER));
    assert.ok(AppErrorLike(403, "You do not have permission to perform this action")(generic.error));
    assert.equal(generic.error.code, "FORBIDDEN");
    const own = await run(CLASSES.create, ctx(TEACHER), { refusal: "Only the administrator creates classes" });
    assert.ok(AppErrorLike(403, "Only the administrator creates classes")(own.error));
  });

  it("says when the module is switched off, before looking at the role", async () => {
    const tenantId = await school(["library"]);
    const { error, locals } = await run(INVOICES.read, { ...ctx(ADMIN), tenantId });
    assert.ok(AppErrorLike(403, "This module is not switched on for your school")(error));
    /* the attempt is still attributed to the permission */
    assert.equal(locals.permission, "finance.unitInvoices.read");
  });

  it("lets a policy or a grant through, like hasPermission", async () => {
    assert.equal(
      (await run(CLASSES.archive, ctx(TEACHER, { policy: { added: [CLASSES.archive.key] } }))).nextCalled,
      true
    );
    assert.equal((await run(BOOKS.issue, ctx(STAFF, { grants: [BOOKS.issue.key] }))).nextCalled, true);
  });
});
