/* Anonymous helpdesk raisers stay out of the logs (AUD-141): the raiser routes mark the request
   (myTicket.routes.js hideRaiser) and the access log then writes no user id, role, IP or browser
   (common/logging/actor.js).

     node --test test/unit/common/log-actor.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actorFields } from "../../../src/common/logging/actor.js";
import { isolateModules } from "../academics/helpers/isolate.js";

const ROUTES = "src/modules/helpdesk/tickets/routes/myTicket.routes.js";
const load = isolateModules({ files: { [ROUTES]: [] } });
const { hideRaiser } = await load(ROUTES);

const request = ({ method = "GET", path = "/", body } = {}) => ({
  method,
  path,
  body,
  ip: "203.0.113.7",
  context: { tenantId: "t", userId: "u-raiser", role: "PARENT" },
  get: name => (name === "user-agent" ? "Browser/1" : undefined)
});
const marked = req => {
  const res = { locals: {} };
  hideRaiser(req, res, () => {});
  return res;
};

describe("log lines of anonymous raisers (AUD-141)", () => {
  it("writes who sent an ordinary request", () => {
    assert.deepEqual(actorFields(request(), { locals: {} }), {
      userId: "u-raiser",
      role: "PARENT",
      ip: "203.0.113.7",
      userAgent: "Browser/1"
    });
  });

  it("leaves out the user id, role, IP and browser when the request is marked", () => {
    const fields = actorFields(request(), { locals: { hideActor: true } });
    assert.deepEqual(fields, { userId: null, role: null, ip: null, userAgent: null, actorHidden: true });
  });

  it("marks an anonymous raise, the list and every request on one ticket, not a named raise", () => {
    assert.equal(marked(request({ method: "POST", body: { isAnonymous: true } })).locals.hideActor, true);
    assert.equal(marked(request({ method: "POST", body: { isAnonymous: false } })).locals.hideActor, undefined);
    /* The list may hand over or use a follow-up token */
    assert.equal(marked(request()).locals.hideActor, true);
    assert.equal(marked(request({ path: "/0d6c.../replies", method: "POST" })).locals.hideActor, true);
    assert.equal(marked(request({ path: "/0d6c..." })).locals.hideActor, true);
  });
});
