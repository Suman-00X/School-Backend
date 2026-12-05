import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, get, post, person, settleJobs, tokenFor } from "../helpers/harness.js";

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
    /* Only an administrator creates module administrators */
    await post("/api/v1/users/staff", { role: "LIBRARIAN", user: person("x2") }, { as: h.tokens.principal }, 403);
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
