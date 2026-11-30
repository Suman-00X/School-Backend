import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { h, world, request, post } from "../helpers/harness.js";

/* AUD-045 (AR-C2A-7): certificate and report card formats hold layout and text only: nothing
   runs and nothing is loaded from the internet, wherever the document is shown */

const A = "/api/v1/academics";
const F = `${A}/certificate-formats`;
const C = `${A}/certificates`;
const HOSTILE = [
  `<div id="x">x<script>window.__x=2</script>`,
  `<img src=x onerror="window.__x=1">`,
  `<img src="http://example.invalid/beacon.png">`,
  `<link rel=stylesheet href="http://example.invalid/x.css">`,
  `<meta http-equiv="refresh" content="0;url=http://example.invalid/">`,
  `<td style="background:url(http://example.invalid/bg.png)">t</td></div>`
].join("");
const NETWORK = /example\.invalid|<script|onerror|<meta http-equiv="refresh"|<link/i;

describe("certificate formats: layout and text only", () => {
  it("refuses a format with script, event handlers, remote images, links or a refresh, naming each", async () => {
    for (const url of [`${F}/bonafide/preview`, `${F}/bonafide/versions`]) {
      const res = await request("POST", url, { body: { name: "Unsafe", html: HOSTILE, css: "" } });
      assert.equal(res.status, 422, JSON.stringify(res.body));
      for (const what of ["<script>", "onerror=", "example.invalid/beacon.png", "<link>", "<meta>"]) {
        assert.ok(res.body.message.includes(what), `${url}: ${what} in "${res.body.message}"`);
      }
    }
    const css = await request("POST", `${F}/bonafide/preview`, {
      body: {
        html: "<p>x</p>",
        css: "@import url(http://example.invalid/i.css); p{background:\\75 rl(http://example.invalid/a)}"
      }
    });
    assert.equal(css.status, 422);
    assert.match(css.body.message, /@import/);
  });

  it("previews an embedded image and the logo placeholder, in a document that may load nothing", async () => {
    const html = (
      await post(
        `${F}/bonafide/preview`,
        {
          html: `<p>{{student.name}}</p><img src="data:image/png;base64,iVBORw0KGgo=" alt="seal">{{#if school.logo}}<img src="{{school.logo}}" alt="">{{/if}}`,
          css: "p{color:#333}"
        },
        {},
        200
      )
    ).data.html;
    assert.match(
      html,
      /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">/
    );
    assert.match(html, /<img src="data:image\/png;base64,iVBORw0KGgo=" alt="seal">/);
    assert.doesNotMatch(html, /http:\/\//);
  });

  it("a version stored before formats were checked is cut down whenever it is shown", async () => {
    /* Written past the API, as an old version would be */
    const [{ max }] = (
      await h.pool.query(
        "SELECT max(version) AS max FROM certificate_format_versions WHERE tenant_id = $1 AND type = 'BONAFIDE'",
        [h.tenant.id]
      )
    ).rows;
    await h.pool.query(
      `INSERT INTO certificate_format_versions (tenant_id, type, version, name, html, css)
       VALUES ($1, 'BONAFIDE', $2, 'Old unsafe', $3, $4)`,
      [h.tenant.id, max + 1, `<p>{{student.name}}</p>${HOSTILE}`, "@import url(http://example.invalid/i.css);"]
    );
    try {
      const preview = (
        await post(`${C}/preview`, { type: "BONAFIDE", studentId: world.s1.id, inputs: { purpose: "Bank" } }, {}, 200)
      ).data.html;
      assert.match(preview, /Fstudent1 Lstudent1/);
      assert.doesNotMatch(preview, NETWORK);
      assert.doesNotMatch(preview, /@import/);
    } finally {
      await h.pool.query(
        "DELETE FROM certificate_format_versions WHERE tenant_id = $1 AND type = 'BONAFIDE' AND version = $2",
        [h.tenant.id, max + 1]
      );
    }
  });
});
