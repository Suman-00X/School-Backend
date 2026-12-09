/* Follow-up tokens of anonymous helpdesk tickets (AUD-141): random, read from the header,
   stored only as their SHA-256.

     node --test test/unit/helpdesk/follow-up.test.js */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import {
  MAX_FOLLOW_UP_TOKENS,
  followUpHashes,
  hashFollowUpToken,
  newFollowUpToken
} from "../../../src/modules/helpdesk/shared/utils/followUp.util.js";

describe("helpdesk follow-up tokens (AUD-141)", () => {
  it("makes 43-character base64url tokens, a new one each time", () => {
    const a = newFollowUpToken();
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(a, newFollowUpToken());
  });

  it("stores the SHA-256 of a token, in hex", () => {
    const token = newFollowUpToken();
    assert.equal(hashFollowUpToken(token), createHash("sha256").update(token).digest("hex"));
  });

  it("reads the header's well-formed tokens once each, ignoring the rest", () => {
    const [a, b] = [newFollowUpToken(), newFollowUpToken()];
    assert.deepEqual(followUpHashes(` ${a}, ${b},${a},nonsense,,${"x".repeat(44)}`), [a, b].map(hashFollowUpToken));
    assert.deepEqual(followUpHashes(undefined), []);
    assert.deepEqual(followUpHashes(""), []);
  });

  it("reads at most MAX_FOLLOW_UP_TOKENS", () => {
    const many = Array.from({ length: MAX_FOLLOW_UP_TOKENS + 5 }, newFollowUpToken);
    assert.equal(followUpHashes(many.join(",")).length, MAX_FOLLOW_UP_TOKENS);
  });
});
