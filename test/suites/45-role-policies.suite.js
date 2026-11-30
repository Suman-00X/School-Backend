import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { h, world, request, call, get } from "../helpers/harness.js";

/* AUD-069 (AR-C2A-4): a school takes permissions from a built-in role and adds allowlisted
   ones to it; authorize(), hasPermission() and the access view the web app uses follow */

const AC = "/api/v1/administration/access";
const as = token => ({ as: token });
const put = (url, body, options = {}, status = 200) => call("PUT", url, { ...options, body }, status);
const keysOf = access => access.modules.flatMap(m => m.resources.flatMap(r => r.permissions.map(p => p.key)));
const sourcesOf = (access, key) =>
  access.modules.flatMap(m => m.resources.flatMap(r => r.permissions)).find(p => p.key === key)?.sources ?? [];

const reset = role => put(`${AC}/role-policies/${role}`, { removed: [], added: [] });

describe("role policies", () => {
  after(async () => {
    /* Back to the built-in roles: the API matrix runs on them */
    await reset("INVENTORY_MANAGER");
    await reset("TEACHER");
  });

  it("lists every employee role but ADMIN, for the administrator only", async () => {
    const list = await get(`${AC}/role-policies`);
    assert.equal(list.data.length, 10);
    assert.ok(!list.data.some(p => p.role === "ADMIN"));
    assert.ok(list.data.every(p => !p.removed.length && !p.added.length));
    assert.equal((await request("GET", `${AC}/role-policies`, as(h.tokens.principal))).status, 403);

    const one = (await get(`${AC}/role-policies/INVENTORY_MANAGER`)).data;
    const entries = one.modules.flatMap(m => m.resources.flatMap(r => r.permissions));
    const directory = entries.find(p => p.key === "users.students.read");
    assert.deepEqual(
      { byDefault: directory.byDefault, held: directory.held, removable: directory.removable },
      { byDefault: true, held: true, removable: true }
    );
    const owned = entries.find(p => p.key.startsWith("inventory."));
    assert.equal(owned.removable, false, "an owner role keeps its own module");
    assert.ok(!entries.some(p => p.key === "users.accounts.update"), "admin-only keys are not offered");
  });

  it("takes a permission from one role: 403 at once, other roles unaffected, the access view follows", async () => {
    const saved = await put(`${AC}/role-policies/INVENTORY_MANAGER`, { removed: ["users.students.read"] });
    assert.deepEqual(saved.data.removed, ["users.students.read"]);
    assert.equal(saved.message, "Role policy of INVENTORY_MANAGER: removed users.students.read");

    assert.equal((await request("GET", "/api/v1/users/students", as(h.tokens.inventoryManager))).status, 403);
    assert.equal((await request("GET", "/api/v1/users/students", as(h.tokens.librarian))).status, 200);
    const mine = (await get(`${AC}/me/access`, as(h.tokens.inventoryManager))).data;
    assert.ok(!keysOf(mine).includes("users.students.read"));

    /* Recorded with what changed */
    for (let i = 0; i < 50; i++) {
      const entry = await h.modules.AuditLog.findOne({ permission: "administration.access.managePolicies" }).lean();
      if (entry) {
        assert.match(entry.summary, /removed users\.students\.read/);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("no audit entry for the policy change");
  });

  it("adds an allowlisted permission: teachers read their own students' sensitive details", async () => {
    const own = (await get("/api/v1/users/students?limit=1", as(h.tokens.teacher))).data[0];
    assert.ok(!("category" in (await get(`/api/v1/users/students/${own.id}`, as(h.tokens.teacher))).data));

    await put(`${AC}/role-policies/TEACHER`, { added: ["users.students.readSensitive"] });
    assert.ok("category" in (await get(`/api/v1/users/students/${own.id}`, as(h.tokens.teacher))).data);
    const mine = (await get(`${AC}/me/access`, as(h.tokens.teacher))).data;
    assert.deepEqual(sourcesOf(mine, "users.students.readSensitive"), [{ type: "POLICY", role: "TEACHER" }]);
    /* The teacher's scope still applies: world.s3 is in 2-A, which this teacher does not teach */
    assert.equal((await request("GET", `/api/v1/users/students/${world.s3.id}`, as(h.tokens.teacher))).status, 404);
  });

  it("refuses what is not on the allowlist, and non-administrators", async () => {
    const refused = async (role, body, pattern) => {
      const res = await request("PUT", `${AC}/role-policies/${role}`, { body });
      assert.equal(res.status, 422, JSON.stringify(res.body));
      assert.match(res.body.message, pattern);
    };
    await refused("STAFF", { added: ["users.accounts.update"] }, /cannot be added to STAFF/);
    await refused("PRINCIPAL", { added: ["administration.access.manageOwners"] }, /cannot be added/);
    await refused("TEACHER", { added: ["library.books.manage"] }, /cannot be added/);
    await refused("LIBRARIAN", { removed: ["library.books.manage"] }, /cannot be removed from LIBRARIAN/);
    await refused("TEACHER", { removed: ["administration.access.readOwn"] }, /cannot be removed/);
    await refused("STAFF", { added: ["no.such.permission"] }, /cannot be added/);
    assert.equal((await request("PUT", `${AC}/role-policies/ADMIN`, { body: { removed: [] } })).status, 400);
    assert.equal(
      (
        await request("PUT", `${AC}/role-policies/STAFF`, {
          body: { removed: ["users.students.read"] },
          as: h.tokens.principal
        })
      ).status,
      403
    );
  });

  it("an empty policy is the built-in role again", async () => {
    await reset("INVENTORY_MANAGER");
    assert.equal((await request("GET", "/api/v1/users/students", as(h.tokens.inventoryManager))).status, 200);
    const list = await get(`${AC}/role-policies`);
    assert.ok(list.data.find(p => p.role === "INVENTORY_MANAGER").removed.length === 0);
  });
});
