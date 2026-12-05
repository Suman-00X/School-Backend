import path from "node:path";

/* ESLint rule (AUD-149, AR-CQB-1): code in src/modules/<module>/ reaches another module only
   through that module's public entry points:
     src/modules/<other>/index.js                  the module's routers (mounted elsewhere)
     src/modules/<other>/<submodule>/index.js      services, constants, permissions (shared/ too)
     src/modules/<other>/<submodule>/models/index.js  tables and models other modules read or join
   Imports inside one module, and the entry points outside src/modules (routes.js, jobs.js,
   database.schema.js…), are not checked. */
const MODULES = `${path.sep}src${path.sep}modules${path.sep}`;

const moduleParts = file => {
  const at = file.lastIndexOf(MODULES);
  return at < 0 ? null : file.slice(at + MODULES.length).split(path.sep);
};

const isEntryPoint = rest =>
  (rest.length === 1 && rest[0] === "index.js") ||
  (rest.length === 2 && rest[1] === "index.js") ||
  (rest.length === 3 && rest[1] === "models" && rest[2] === "index.js");

export default {
  meta: {
    type: "problem",
    docs: { description: "Import another module only through its public index.js entry points" },
    schema: [],
    messages: {
      deep: "{{target}} is inside the {{module}} module. Import it through src/modules/{{module}}/index.js, src/modules/{{module}}/<submodule>/index.js or src/modules/{{module}}/<submodule>/models/index.js, exporting it there if other modules need it (docs/DECISIONS.md AR-CQB-1)."
    }
  },
  create(context) {
    const file = context.filename;
    const own = moduleParts(file);
    if (!own) return {};

    const check = source => {
      if (!source || typeof source.value !== "string" || !source.value.startsWith(".")) return;
      const target = moduleParts(path.resolve(path.dirname(file), source.value));
      if (!target || target[0] === own[0] || isEntryPoint(target.slice(1))) return;
      context.report({
        node: source,
        messageId: "deep",
        data: { target: `src/modules/${target.join("/")}`, module: target[0] }
      });
    };

    return {
      ImportDeclaration: node => check(node.source),
      ExportNamedDeclaration: node => check(node.source),
      ExportAllDeclaration: node => check(node.source),
      ImportExpression: node => check(node.source)
    };
  }
};
