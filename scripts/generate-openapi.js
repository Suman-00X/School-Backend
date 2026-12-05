/* Writes docs/openapi.json, the API's OpenAPI 3.1 document, from the live route table (the
   same document as GET /api/v1/openapi.json): request schemas from validate(), permissions
   from authorize(), response schemas from responds(). The web app generates its API types
   from it (School-Frontend: npm run api:types). CI fails when it is out of date.

     npm run docs:openapi              write docs/openapi.json
     npm run docs:openapi -- --generic also list the routes without a response schema */
import fs from "node:fs";
import path from "node:path";

/* The route table needs config to load, but nothing connects */
process.env.DATABASE_URL ||= "postgres://docs@localhost/docs";
process.env.MONGO_URI ||= "mongodb://localhost/docs";
process.env.JWT_SECRET ||= "docs";
process.env.LOG_LEVEL = "silent";

const { buildApiDocument } = await import("../src/apiDocument.js");

const spec = buildApiDocument();

const GENERIC = "#/components/schemas/Success";
const operations = Object.entries(spec.paths).flatMap(([route, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({ route, method: method.toUpperCase(), operation }))
);
const generic = operations.filter(({ operation }) =>
  Object.entries(operation.responses).some(
    ([code, response]) => code.startsWith("2") && response.content?.["application/json"]?.schema?.$ref === GENERIC
  )
);

const target = path.resolve(import.meta.dirname, "../docs/openapi.json");
fs.writeFileSync(target, `${JSON.stringify(spec, null, 2)}\n`);
console.log(
  `Wrote ${operations.length} operations to docs/openapi.json ` +
    `(${operations.length - generic.length} with a response schema, ${generic.length} with the generic envelope)`
);
if (process.argv.includes("--generic")) {
  for (const { method, route } of generic) console.log(`  ${method} ${route}`);
}
process.exit(0);
