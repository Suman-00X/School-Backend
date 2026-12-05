import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, del, get, patch, post, person, request, settleJobs, tokenFor } from "../helpers/harness.js";

/* One administrator per non-academic module (D-51); suites 10–14 act as them */
const MANAGERS = [
  ["librarian", "LIBRARIAN"],
  ["transportManager", "TRANSPORT_MANAGER"],
  ["hostelManager", "HOSTEL_MANAGER"],
  ["hrManager", "HR_MANAGER"],
  ["inventoryManager", "INVENTORY_MANAGER"],
  ["helpdeskManager", "HELPDESK_MANAGER"]
];

describe("module administrators", () => {
  it("creates an administrator account for each non-academic module", async () => {
    for (const [key, role] of MANAGERS) {
      const staff = await post("/api/v1/users/staff", { role, user: person(key) });
      assert.equal(staff.data.user.role, role);
      world[key] = staff.data;
      h.tokens[key] = tokenFor(staff.data.userId, role);
    }
    /* The principal keeps no staff records (owner decision 2026-12-05) */
    await post("/api/v1/users/staff", { role: "LIBRARIAN", user: person("x2") }, { as: h.tokens.principal }, 403);
  });

  it("the HR manager keeps staff records, never an administrator's, principal's or HR manager's", async () => {
    const S = "/api/v1/users/staff";
    const as = h.tokens.hrManager;
    /* Adds, reads, edits and deactivates an office employee */
    const clerk = await post(S, { role: "ACCOUNTANT", user: person("hrkeptclerk") }, { as });
    assert.equal(clerk.data.user.role, "ACCOUNTANT");
    assert.ok((await get(`${S}?limit=100`, { as })).data.some(s => s.id === clerk.data.id));
    const edited = await patch(`${S}/${clerk.data.id}`, { designation: "Fee clerk" }, { as });
    assert.equal(edited.data.designation, "Fee clerk");
    const clerkToken = tokenFor(clerk.data.userId, "ACCOUNTANT");
    assert.equal((await request("GET", "/api/v1/me", { as: clerkToken })).status, 200);
    await del(`${S}/${clerk.data.id}`, { as });
    assert.equal((await request("GET", "/api/v1/me", { as: clerkToken })).status, 401, "signed out");
    assert.equal((await get(`/api/v1/users/${clerk.data.userId}`)).data.isActive, false);

    /* Never the accounts only an administrator keeps, and never a role change */
    for (const role of ["ADMIN", "PRINCIPAL", "HR_MANAGER"]) {
      const res = await request("POST", S, { as, body: { role, user: person(`hr-${role}`) } });
      assert.equal(res.status, 403, role);
      assert.match(res.body.message, /Only an administrator/);
    }
    const head = (await get(`${S}?role=PRINCIPAL&limit=1`)).data[0];
    assert.equal((await request("PATCH", `${S}/${head.id}`, { as, body: { designation: "x" } })).status, 403);
    assert.equal((await request("DELETE", `${S}/${head.id}`, { as })).status, 403);
    assert.equal(
      (await request("PUT", `/api/v1/users/${world.librarian.userId}/role`, { as, body: { role: "STAFF" } })).status,
      403
    );

    /* The principal: no staff records, still the teachers */
    assert.equal((await request("GET", S, { as: h.tokens.principal })).status, 403);
    assert.equal((await request("GET", "/api/v1/users/teachers", { as: h.tokens.principal })).status, 200);
  });

  it("can be an announcement's audience, role by role", async () => {
    const C = "/api/v1/communication";
    const announcements = async token =>
      (await get("/api/v1/me/notifications?limit=100&type=ANNOUNCEMENT", { as: token })).data;
    const draft = await post(`${C}/announcements`, {
      title: "Stock-taking on Friday",
      body: "Library and stores close at noon.",
      audience: { roles: ["LIBRARIAN", "INVENTORY_MANAGER"] }
    });
    assert.deepEqual(draft.data.audience.roles, ["LIBRARIAN", "INVENTORY_MANAGER"]);
    await post(`${C}/announcements/${draft.data.id}/publication`, {}, {}, 200);
    await settleJobs();
    assert.equal((await get(`${C}/announcements/${draft.data.id}`)).data.recipientCount, 2);
    for (const key of ["librarian", "inventoryManager"])
      assert.ok(
        (await announcements(h.tokens[key])).some(n => n.title.includes("Stock-taking")),
        key
      );
    assert.ok(!(await announcements(h.tokens.hrManager)).some(n => n.title.includes("Stock-taking")));
  });
});
