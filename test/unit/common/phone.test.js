/* Indian mobile numbers to E.164 (common/messaging/phone.js): the ways people type a number
   (spaces, dashes, brackets, a leading 0, 91 or +91), what is refused (landlines, numbers
   starting 0-5, foreign numbers, wrong lengths), and the helpers for gateways and logs.

     node --test test/unit/common/phone.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { indianMobile, maskPhone, withoutPlus } from "../../../src/common/messaging/phone.js";

describe("indianMobile", () => {
  it("accepts a bare ten-digit mobile number", () => {
    assert.equal(indianMobile("9876543210"), "+919876543210");
  });

  it("accepts every mobile series 6, 7, 8 and 9", () => {
    for (const first of ["6", "7", "8", "9"]) assert.equal(indianMobile(`${first}123456789`), `+91${first}123456789`);
  });

  it("accepts the national trunk prefix 0", () => {
    assert.equal(indianMobile("09876543210"), "+919876543210");
    assert.equal(indianMobile("098765 43210"), "+919876543210");
  });

  it("accepts +91 and 91 country-code forms", () => {
    assert.equal(indianMobile("+919876543210"), "+919876543210");
    assert.equal(indianMobile("919876543210"), "+919876543210");
    assert.equal(indianMobile("+91 98765 43210"), "+919876543210");
    assert.equal(indianMobile("+91-98765-43210"), "+919876543210");
  });

  it("ignores spaces, dashes, dots and brackets anywhere", () => {
    assert.equal(indianMobile(" (+91) 98765.43210 "), "+919876543210");
    assert.equal(indianMobile("98-76-54-32-10"), "+919876543210");
    assert.equal(indianMobile("\t9876543210\n"), "+919876543210");
  });

  it("takes a number value as well as a string", () => {
    assert.equal(indianMobile(9876543210), "+919876543210");
    assert.equal(indianMobile(919876543210), "+919876543210");
  });

  it("refuses ten-digit numbers starting 0-5 (not a mobile series)", () => {
    for (const first of ["1", "2", "3", "4", "5"]) assert.equal(indianMobile(`${first}876543210`), null);
  });

  it("refuses landlines whose STD code starts 1-5", () => {
    assert.equal(indianMobile("044-2345 6789"), null); // Chennai
    assert.equal(indianMobile("011 23456789"), null); // Delhi
    assert.equal(indianMobile("+91 22 2345 6789"), null); // Mumbai
    assert.equal(indianMobile("033 2345 6789"), null); // Kolkata
  });

  it("cannot tell a landline whose STD code starts 6-9 from a mobile (same ten-digit shape)", () => {
    /* Bengaluru 080-2345 6789 is national number 80 2345 6789, which is also a valid mobile
       shape: accepted as a mobile. Current behaviour, documented here; SMS to it would fail. */
    assert.equal(indianMobile("080-2345 6789"), "+918023456789");
  });

  it("refuses foreign numbers, including ones that look Indian after the country code", () => {
    assert.equal(indianMobile("+1 415 555 2671"), null);
    assert.equal(indianMobile("+44 7700 900123"), null);
    assert.equal(indianMobile("+971501234567"), null);
    assert.equal(indianMobile("+9198765432100"), null); // one digit too many
  });

  it("refuses wrong lengths", () => {
    assert.equal(indianMobile("987654321"), null);
    assert.equal(indianMobile("98765432101"), null);
    assert.equal(indianMobile("+9198765"), null);
  });

  it("refuses a doubled prefix and the international 00 prefix", () => {
    assert.equal(indianMobile("+91 0 98765 43210"), null);
    assert.equal(indianMobile("0091 98765 43210"), null);
    assert.equal(indianMobile("91 0 9876543210"), null);
  });

  it("refuses letters, other separators and empty values", () => {
    assert.equal(indianMobile("98765 4321O"), null); // letter O
    assert.equal(indianMobile("98765/43210"), null);
    assert.equal(indianMobile("9876543210 ext 2"), null);
    assert.equal(indianMobile(""), null);
    assert.equal(indianMobile(null), null);
    assert.equal(indianMobile(undefined), null);
  });

  it("treats 91 followed by ten digits as the country code, even when it could be a typo", () => {
    /* "9198765432" alone is ten digits starting 9: a valid mobile of its own */
    assert.equal(indianMobile("9198765432"), "+919198765432");
    /* twelve digits starting 91: the country code is taken off */
    assert.equal(indianMobile("919198765432"), "+919198765432");
  });

  it("is idempotent on its own output", () => {
    const once = indianMobile("098765-43210");
    assert.equal(indianMobile(once), once);
  });
});

describe("withoutPlus", () => {
  it("drops a leading plus only", () => {
    assert.equal(withoutPlus("+919876543210"), "919876543210");
    assert.equal(withoutPlus("919876543210"), "919876543210");
    assert.equal(withoutPlus("+91+98"), "91+98");
  });
});

describe("maskPhone", () => {
  it("keeps the country code and the last four digits of an E.164 number", () => {
    assert.equal(maskPhone("+919876543210"), "+91******3210");
  });

  it("masks short values completely", () => {
    assert.equal(maskPhone("1234"), "****");
    assert.equal(maskPhone(""), "****");
    assert.equal(maskPhone(null), "****");
  });

  it("shows five to seven characters unmasked (head and tail overlap); eight or more get stars", () => {
    /* Suspected weakness, current behaviour: a 5-7 character value is printed in full (with
       overlapping characters repeated). Real E.164 numbers are 13 characters, so unaffected. */
    assert.equal(maskPhone("12345"), "1232345");
    assert.equal(maskPhone("1234567"), "1234567");
    assert.equal(maskPhone("12345678"), "123*5678");
  });
});
