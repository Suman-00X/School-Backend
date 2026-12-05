/* Response contracts (AUD-174): the routes that declare what they answer (responds(),
   validators/*.responses.js) answered exactly that in every suite before this one, and
   docs/openapi.json is the document the routes give today */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { request } from "../helpers/harness.js";

describe("Response contracts", () => {
  it("every 2xx answer of a route with a response schema matched the schema", async () => {
    const { responseViolations } = await import("../../src/common/openapi/responses.js");
    const report = responseViolations
      .map(v => `${v.route} (${v.status}):\n    ${v.issues.join("\n    ")}`)
      .join("\n  ");
    assert.equal(responseViolations.length, 0, `Answers that do not match their documented schema:\n  ${report}`);
  });

  it("docs/openapi.json is up to date (npm run docs:openapi)", async () => {
    const live = (await request("GET", "/api/v1/openapi.json", { as: null })).body;
    const file = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../../docs/openapi.json"), "utf8"));
    assert.deepEqual(file, live, "docs/openapi.json is stale: run npm run docs:openapi and commit it");
  });

  it("documents response schemas as named components with the success envelope", async () => {
    const doc = (await request("GET", "/api/v1/openapi.json", { as: null })).body;
    const list = doc.paths["/api/v1/academics/classes"].get;
    const answer = list.responses["200"].content["application/json"].schema;
    assert.deepEqual(answer.required, ["success", "message", "data"]);
    assert.equal(answer.properties.data.items.$ref, "#/components/schemas/SchoolClass");
    assert.equal(answer.properties.meta.$ref, "#/components/schemas/ListMeta");
    assert.ok(doc.components.schemas.SchoolClass.properties.className);
    assert.deepEqual(list["x-permission"].key, "academics.classes.read");
    assert.ok(list["x-permission"].roles.includes("ADMIN"));
    /* The admin console signs in with its own cookie */
    assert.deepEqual(doc.paths["/api/v1/platform/schools"].get.security, [{ systemAdminSession: [] }]);
  });
});
