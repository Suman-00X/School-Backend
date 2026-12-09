/* Which failed email sends are the platform's email set-up (B2) rather than the address:
   the console says "Email is not set up on the platform" for those, not "check the address".

     node --test test/unit/communication/email-errors.test.js */
import "../common/offline-env.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emailNotSetUp } from "../../../src/common/messaging/email.js";

/* Shaped like the SMTP client's errors */
const smtpError = (message, fields = {}) => Object.assign(new Error(message), fields);

describe("emailNotSetUp", () => {
  it("treats a provider refusing our sender domain (5.7.x) as set-up", () => {
    const err = smtpError(
      "Can't send mail - all recipients were rejected: 554 5.7.1 Domain example.test is not allowed to send",
      { code: "EENVELOPE", responseCode: 554, response: "554 5.7.1 Domain example.test is not allowed to send" }
    );
    assert.equal(emailNotSetUp(err), true);
  });

  it("treats sign-in and connection failures, and a missing SMTP_URL, as set-up", () => {
    assert.equal(
      emailNotSetUp(smtpError("Invalid login: 535 Authentication failed", { code: "EAUTH", responseCode: 535 })),
      true
    );
    assert.equal(emailNotSetUp(smtpError("connect ECONNREFUSED", { code: "ECONNECTION" })), true);
    assert.equal(emailNotSetUp(smtpError("EMAIL_DRIVER=smtp requires SMTP_URL")), true);
  });

  it("treats a refused or full mailbox as the address, not set-up", () => {
    const unknown = smtpError("Can't send mail - all recipients were rejected: 550 5.1.1 User unknown", {
      code: "EENVELOPE",
      responseCode: 550,
      response: "550 5.1.1 User unknown"
    });
    assert.equal(emailNotSetUp(unknown), false);
    assert.equal(emailNotSetUp(smtpError("452 4.2.2 Mailbox full", { responseCode: 452 })), false);
    assert.equal(emailNotSetUp(null), false);
  });
});
