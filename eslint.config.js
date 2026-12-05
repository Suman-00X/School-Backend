import js from "@eslint/js";
import globals from "globals";
import moduleBoundaries from "./scripts/eslint/module-boundaries.js";

export default [
  { ignores: ["node_modules/", "migrations/", "migrations-platform/", "storage/", "coverage/", ".claude/"] },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.node }
    },
    rules: {
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_|^next$|^req$|^res$", varsIgnorePattern: "^_", caughtErrors: "none" }
      ],
      "no-console": "error",
      eqeqeq: ["error", "always"],
      "prefer-const": "error",
      "no-var": "error",
      "object-shorthand": "error"
    }
  },
  {
    /* The framework layer must not depend on modules */
    files: ["src/common/**/*.js"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/modules/**"], message: "src/common is framework-only and must not import module code" }
          ]
        }
      ]
    }
  },
  {
    /* A module reaches another only through its public index.js entry points (AUD-149,
       docs/DECISIONS.md AR-CQB-1); import cycles across modules: npm run check:cycles */
    files: ["src/modules/**/*.js"],
    plugins: { local: { rules: { "module-boundaries": moduleBoundaries } } },
    rules: { "local/module-boundaries": "error" }
  },
  {
    files: ["scripts/**/*.js", "test/**/*.js"],
    rules: { "no-console": "off" }
  }
];
