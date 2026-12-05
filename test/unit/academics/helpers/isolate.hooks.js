/* Module hooks for isolate.js (run on the loader thread). For each isolated file, every import
   not on its keep list resolves to a generated stub that exports the names the file imports as
   inert values (callable, any property, never a thenable). `redirect` swaps one resolved
   module for another (e.g. a submodule's index.js for the one service it re-exports).
   Loading env.config.js (which reads .env) fails the test instead. */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const STUB = "unit-stub:";
let isolated = {};
let redirect = {};

export const initialize = data => {
  isolated = data.isolated ?? {};
  redirect = data.redirect ?? {};
};

export const resolve = async (specifier, context, next) => {
  const keep = context.parentURL && isolated[context.parentURL];
  if (keep && !keep.includes(specifier) && !specifier.startsWith("node:")) {
    const query = new URLSearchParams({ parent: context.parentURL, specifier });
    return { url: `${STUB}?${query}`, shortCircuit: true };
  }
  const resolved = await next(specifier, context);
  /* Never the configuration: it reads .env (real databases) and checks the environment */
  if (resolved.url.endsWith("/src/common/config/env.config.js")) {
    throw new Error(`A unit test reached env.config.js (from ${context.parentURL}): keep or stub that import`);
  }
  return redirect[resolved.url] ? { ...resolved, url: redirect[resolved.url] } : resolved;
};

/* The names `parent` imports from `specifier` (named, default; namespaces need none) */
const importedNames = (source, specifier) => {
  const names = new Set();
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^import\\s+([^;]*?)\\s+from\\s+["']${escaped}["']`, "gm");
  for (const [, clause] of source.matchAll(pattern)) {
    const named = clause.match(/\{([^}]*)\}/);
    if (named) {
      for (const part of named[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0];
        if (name) names.add(name);
      }
    }
  }
  return names;
};

const INERT = `const inert = new Proxy(function () {}, {
  get: (_, key) => (key === "then" || typeof key === "symbol" ? undefined : inert),
  apply: () => inert,
  construct: () => inert
});
export default inert;`;

export const load = async (url, context, next) => {
  if (!url.startsWith(STUB)) return next(url, context);
  const query = new URLSearchParams(url.slice(STUB.length + 1));
  const source = await readFile(fileURLToPath(query.get("parent")), "utf8");
  const names = [...importedNames(source, query.get("specifier"))].filter(name => name !== "default");
  const exports = names.map(name => `export const ${name} = inert;`).join("\n");
  return { format: "module", source: `${INERT}\n${exports}\n`, shortCircuit: true };
};
