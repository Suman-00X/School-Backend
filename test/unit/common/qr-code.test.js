/* The QR code of the admin console's authenticator setup (common/utils/qrCode.util.js, U15):
   an SVG data URL whose dark modules are exactly the encoder's, inside a four-module quiet zone.

     node --test test/unit/common/qr-code.test.js */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import qrcode from "qrcode-generator";
import { qrSvgDataUrl } from "../../../src/common/utils/qrCode.util.js";

const URI = "otpauth://totp/School%20Platform:owner%40platform.test?secret=JBSWY3DPEHPK3PXP&issuer=School%20Platform";
const svgOf = url => Buffer.from(url.slice("data:image/svg+xml;base64,".length), "base64").toString();

describe("QR code data URL", () => {
  it("is an SVG image data URL sized to the code and its quiet zone", () => {
    const url = qrSvgDataUrl(URI);
    assert.match(url, /^data:image\/svg\+xml;base64,/);
    const reference = qrcode(0, "M");
    reference.addData(URI);
    reference.make();
    const box = reference.getModuleCount() + 8;
    assert.match(svgOf(url), new RegExp(`^<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box} ${box}"`));
  });

  it("draws every dark module of the encoder and nothing else", () => {
    const reference = qrcode(0, "M");
    reference.addData(URI);
    reference.make();
    const size = reference.getModuleCount();
    const dark = new Set();
    for (const [, x, y, run] of svgOf(qrSvgDataUrl(URI)).matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g))
      for (let k = 0; k < Number(run); k++) dark.add(`${Number(x) + k - 4},${Number(y) - 4}`);
    let expected = 0;
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++)
        if (reference.isDark(row, col)) {
          expected++;
          assert.ok(dark.has(`${col},${row}`), `module ${col},${row} is drawn`);
        }
    assert.equal(dark.size, expected);
  });
});
