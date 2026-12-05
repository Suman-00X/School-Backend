import { buildOpenApi } from "./common/openapi/openapi.js";
import v1 from "./routes.js";

/* The API's OpenAPI document, generated from the v1 route table: served at
   /api/v1/openapi.json and written to docs/openapi.json (npm run docs:openapi), from which the
   web app generates its API types */
export const buildApiDocument = () =>
  buildOpenApi(v1, {
    basePath: "/api/v1",
    title: "School Management API",
    version: "1.0.0",
    description: "Multi-tenant school management platform. See docs/API.md for conventions.",
    publicPaths: ["/api/v1/public"],
    /* The admin console signs in with its own session cookie, not a school's bearer token */
    securityByPrefix: [{ prefix: "/api/v1/platform", security: [{ systemAdminSession: [] }] }],
    /* platform SESSION_COOKIE */
    securitySchemes: { systemAdminSession: { type: "apiKey", in: "cookie", name: "system_admin_session" } }
  });
