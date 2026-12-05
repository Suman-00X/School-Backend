import { h, post, person, tokenFor, world } from "./harness.js";
import { supplyToSuite } from "./suite-plan.js";

/* Data a suite needs, made on demand instead of taken from an earlier suite (so the suite
   can run alone, test/helpers/suite-plan.js). Each fixture is idempotent: in a full run the
   suite that first creates the data (named below) has already done so and the fixture just
   returns it; run alone, the fixture creates it the same way. Call them from a `before` hook
   of the suite (they need the harness running). */

/* The administrator of each non-academic module (as 09b-module-managers creates them):
   world.<key> is the staff record, h.tokens.<key> a token */
export const MODULE_MANAGERS = {
  librarian: "LIBRARIAN",
  transportManager: "TRANSPORT_MANAGER",
  hostelManager: "HOSTEL_MANAGER",
  hrManager: "HR_MANAGER",
  inventoryManager: "INVENTORY_MANAGER",
  helpdeskManager: "HELPDESK_MANAGER"
};

export const moduleManagers = async (keys = Object.keys(MODULE_MANAGERS)) => {
  supplyToSuite(keys.flatMap(key => [`world.${key}`, `h.tokens.${key}`]));
  for (const key of keys) {
    const role = MODULE_MANAGERS[key];
    if (!role) throw new Error(`No module manager fixture "${key}"`);
    if (!world[key]) world[key] = (await post("/api/v1/users/staff", { role, user: person(key) })).data;
    h.tokens[key] ??= tokenFor(world[key].userId, role);
  }
  return Object.fromEntries(keys.map(key => [key, { staff: world[key], token: h.tokens[key] }]));
};
