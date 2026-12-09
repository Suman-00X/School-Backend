/* Refresh rate limit key: one bucket per session, never one per school.

     node --test test/unit/auth/refresh-rate-key.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { refreshTokenSession } = await import("../../../src/modules/auth/shared/utils/refreshCookie.util.js");

describe("refresh rate limit key", () => {
  it("separates two sessions of the same school", () => {
    const a = refreshTokenSession({ body: { refreshToken: "school-1.session-a.secret" } });
    const b = refreshTokenSession({ body: { refreshToken: "school-1.session-b.secret" } });
    assert.equal(a, "school-1.session-a");
    assert.notEqual(a, b);
  });

  it("reads the cookie when there is no body token, and never includes the secret", () => {
    const key = refreshTokenSession({ body: {}, headers: { cookie: "school_refresh=t1.s1.very-secret" } });
    assert.equal(key, "t1.s1");
  });
});
