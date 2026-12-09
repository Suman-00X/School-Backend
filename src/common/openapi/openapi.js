import { z } from "../validation/zod.js";
import { ERROR_CODES } from "../http/errors.js";

/* Builds an OpenAPI 3.1 document from the live route table (createRouter),
   the zod schemas given to validate(), the permissions given to authorize() and the
   response schemas given to responds() (responses.js). Middleware may add `__openapi`
   ({ parameters, requestBody, summary, description, responses }) to describe itself;
   documented() does that for a route. Schemas named with named() are emitted once under
   components/schemas and referenced. */

/* Collects the named schemas ($defs) of every converted schema into components/schemas */
const createSchemaCollector = () => {
  const components = {};
  const rewrite = node => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!node || typeof node !== "object") return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      out[key] =
        key === "$ref" && typeof value === "string"
          ? value.replace("#/$defs/", "#/components/schemas/")
          : rewrite(value);
    }
    return out;
  };
  const convert = (schema, io) => {
    const json = z.toJSONSchema(schema, {
      io,
      unrepresentable: "any",
      /* A pattern only repeats what the format already says (uuid, date, date-time); in
         responses extra fields are allowed (and simply not documented) */
      override: ({ jsonSchema }) => {
        if (jsonSchema.format && jsonSchema.pattern) delete jsonSchema.pattern;
        /* z.number().int() says "safe integer" with these bounds */
        if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
        if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
        if (io === "output" && jsonSchema.additionalProperties === false) delete jsonSchema.additionalProperties;
      }
    });
    delete json.$schema;
    const defs = json.$defs ?? {};
    delete json.$defs;
    for (const [id, def] of Object.entries(defs)) {
      const value = rewrite(def);
      const known = components[id];
      if (known && JSON.stringify(known) !== JSON.stringify(value)) {
        throw new Error(`OpenAPI: two different schemas are named "${id}"`);
      }
      components[id] = value;
    }
    /* The root itself may be a named schema */
    return rewrite(json);
  };
  return { components, convert };
};

const joinPath = (...parts) => `/${parts.join("/").split("/").filter(Boolean).join("/")}`;

const summaryFor = (method, path, permission) => {
  if (!permission) return `${method.toUpperCase()} ${path}`;
  const parts = permission.key.split(".");
  const action = parts.pop();
  const resource = parts
    .at(-1)
    .replace(/([A-Z])/g, " $1")
    .toLowerCase();
  return `${action.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase())} — ${resource}`;
};

const errorResponse = description => ({
  description,
  content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } }
});

/* The error answers every route may give, as shared components/responses */
const ERROR_RESPONSES = {
  400: ["InvalidRequest", "Invalid request"],
  401: ["NotSignedIn", "Not signed in"],
  403: ["Forbidden", "Not allowed for your role"],
  404: ["NotFound", "Not found"],
  409: ["Conflict", "Duplicate"],
  422: ["BusinessRule", "Business rule violated"]
};

/* The generic answer of a route without a response schema: { success, message, data: any } */
const successResponse = {
  description: "Success",
  content: { "application/json": { schema: { $ref: "#/components/schemas/Success" } } }
};

/* The success envelope around a route's declared `data` (and meta) */
const envelopeOf = (dataJson, metaJson) => ({
  type: "object",
  required: ["success", "message", "data"],
  properties: {
    success: { const: true },
    message: { type: "string" },
    data: dataJson,
    ...(metaJson && { meta: metaJson })
  }
});

/* A router flagged `__public = true` (mounted before authentication) marks its routes public */
const collectRoutes = (router, prefix, out, isPublic = false) => {
  const open = isPublic || Boolean(router.__public);
  for (const route of router.__routes) out.push({ ...route, fullPath: joinPath(prefix, route.path), isPublic: open });
  for (const mount of router.__mounts) collectRoutes(mount.router, joinPath(prefix, mount.path), out, open);
  return out;
};

const parametersFrom = (convert, location, schema) => {
  if (!schema) return [];
  const json = convert(schema, "input");
  const required = new Set(json.required ?? []);
  return Object.entries(json.properties ?? {}).map(([name, property]) => ({
    name,
    in: location,
    required: location === "path" || required.has(name),
    schema: property
  }));
};

/* A pass-through handler that only describes its route, for what the schemas cannot say:
     router.post("/login", documented({ description, responses: { 200: {...} } }), …)
   A response may give `data` (a zod schema of the envelope's data) instead of `content`. */
export const documented = openapi => {
  const handler = (req, res, next) => next();
  handler.__openapi = openapi;
  return handler;
};

/* securityByPrefix: [{ prefix, security }] for paths signed in another way (the admin
   console's session cookie); securitySchemes are added to the document's own */
export const buildOpenApi = (
  rootRouter,
  { basePath, title, version, description, publicPaths = [], securityByPrefix = [], securitySchemes = {} }
) => {
  const paths = {};
  const { components, convert } = createSchemaCollector();

  const declaredSuccess = ({ data, meta, description: text }) => ({
    description: text ?? "Success",
    content: {
      "application/json": {
        schema: envelopeOf(convert(data, "output"), meta ? convert(meta, "output") : undefined)
      }
    }
  });

  for (const route of collectRoutes(rootRouter, basePath, [])) {
    const handlers = route.handlers.flat();
    const schemas = handlers.find(h => h.__schemas)?.__schemas ?? {};
    const permission = handlers.find(h => h.__permission)?.__permission;
    const declared = handlers.find(h => h.__response)?.__response;
    const extras = handlers.filter(h => h.__openapi).map(h => h.__openapi);

    const openApiPath = route.fullPath.replace(/:(\w+)/g, "{$1}");
    const tag = route.fullPath.slice(basePath.length).split("/").filter(Boolean).slice(0, 2).join(" / ");
    const isPublic = route.isPublic || publicPaths.some(p => route.fullPath.startsWith(p));
    const otherSecurity = securityByPrefix.find(s => route.fullPath.startsWith(s.prefix))?.security;
    /* A route may answer with more than one success code (responds(…, { status: [201, 200] })) */
    const successCodes = [declared?.status ?? (route.method === "post" ? 201 : 200)].flat().map(String);
    const successCode = successCodes[0];

    const operation = {
      tags: [tag || "general"],
      summary: summaryFor(route.method, openApiPath, permission),
      ...(permission && { description: `Permission \`${permission.key}\`. Roles: ${permission.roles.join(", ")}.` }),
      ...Object.assign(
        {},
        ...extras.map(({ summary, description }) => ({
          ...(summary && { summary }),
          ...(description && { description })
        }))
      ),
      /* deprecated() (common/http/deprecation.js) */
      ...(extras.some(e => e.deprecated) && { deprecated: true }),
      ...(isPublic ? { security: [] } : otherSecurity && { security: otherSecurity }),
      /* Who may call it: the permission and the built-in roles that hold it (a school may
         also grant it through operator roles, module ownership or its role policy) */
      ...(permission && { "x-permission": { key: permission.key, roles: [...permission.roles] } }),
      parameters: [
        ...parametersFrom(convert, "path", schemas.params),
        ...parametersFrom(convert, "query", schemas.query),
        ...extras.flatMap(e => e.parameters ?? [])
      ],
      responses: {
        ...Object.fromEntries(successCodes.map(code => [code, declared ? declaredSuccess(declared) : successResponse])),
        ...Object.fromEntries(
          Object.entries(ERROR_RESPONSES).map(([code, [name]]) => [code, { $ref: `#/components/responses/${name}` }])
        )
      }
    };
    /* A route's own responses: each replaces the default description (2xx keep the route's
       success schema); a route that lists its own 2xx answers drops the default one */
    const own = Object.assign({}, ...extras.map(e => e.responses ?? {}));
    const ownSuccess = Object.keys(own).filter(code => code.startsWith("2"));
    const defaultSuccess = operation.responses[successCode];
    if (ownSuccess.length) {
      for (const code of Object.keys(operation.responses)) if (code.startsWith("2")) delete operation.responses[code];
    }
    for (const [code, { data, meta, ...response }] of Object.entries(own)) {
      operation.responses[code] = data
        ? { ...declaredSuccess({ data, meta }), ...response }
        : {
            ...(code.startsWith("2") ? defaultSuccess : errorResponse(ERROR_RESPONSES[code]?.[1] ?? "")),
            ...response
          };
    }

    const requestBody = extras.find(e => e.requestBody)?.requestBody;
    if (requestBody) operation.requestBody = requestBody;
    else if (schemas.body) {
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: convert(schemas.body, "input") } }
      };
    }

    paths[openApiPath] ??= {};
    paths[openApiPath][route.method] = operation;
  }

  return {
    openapi: "3.1.0",
    info: { title, version, description },
    servers: [{ url: "/" }],
    security: [{ bearerAuth: [] }],
    components: {
      responses: Object.fromEntries(Object.values(ERROR_RESPONSES).map(([name, text]) => [name, errorResponse(text)])),
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" }, ...securitySchemes },
      schemas: {
        ...Object.fromEntries(Object.entries(components).sort(([a], [b]) => a.localeCompare(b))),
        Success: {
          type: "object",
          required: ["success", "message", "data"],
          properties: {
            success: { const: true },
            message: { type: "string" },
            data: {},
            meta: {
              type: "object",
              properties: {
                page: { type: "integer" },
                limit: { type: "integer" },
                total: { type: "integer" },
                totalPages: { type: "integer" }
              }
            }
          },
          description: "The answer of a route without a response schema yet: data is not described"
        },
        Error: {
          type: "object",
          required: ["success", "message", "error"],
          properties: {
            success: { const: false },
            message: { type: "string" },
            error: {
              type: "object",
              properties: {
                code: { enum: Object.values(ERROR_CODES) },
                requestId: { type: "string" },
                details: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { location: { type: "string" }, field: { type: "string" }, message: { type: "string" } }
                  }
                }
              }
            }
          }
        }
      }
    },
    paths
  };
};

/* Swagger UI page for the generated document */
export const docsPage = specUrl => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>School API docs</title>
<link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui.css"></head>
<body><div id="ui"></div>
<script src="https://unpkg.com/swagger-ui-dist@5.17.14/swagger-ui-bundle.js" crossorigin></script>
<script>window.ui = SwaggerUIBundle({ url: ${JSON.stringify(specUrl)}, dom_id: "#ui", persistAuthorization: true });</script>
</body></html>`;

export const DOCS_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; img-src 'self' data: https://unpkg.com; connect-src 'self'";
