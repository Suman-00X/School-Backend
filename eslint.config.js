import js from "@eslint/js";
import globals from "globals";
import { builtinRules } from "eslint/use-at-your-own-risk";
import moduleBoundaries from "./scripts/eslint/module-boundaries.js";

/* Readability guardrails for application code (docs/DECISIONS.md AR-CQS-3): a file over 450
   lines (blank lines and comments not counted) warns, over 700 fails; very branchy or deeply
   nested functions warn. The second max-lines limit is the same core rule under a local name. */
const lines = max => ({ max, skipBlankLines: true, skipComments: true });

/* Helpers with one shared definition: a module must not declare its own at top level */
const SHARED_HELPERS =
  "/^(fullName|fullNameWithMiddle|plural|formatMoney|amountText|dash|groupBy|unique|round2|sumOf|csvQuote|" +
  "escapeLike|escapeRegex|queryRows|excluded|objectId|timeOfDay|phoneDigits|hhmm|toTime|sleep|dateIn|noonIn|sectionLabel)$/";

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
    files: ["src/**/*.js"],
    plugins: { readability: { rules: { "max-lines-hard": builtinRules.get("max-lines") } } },
    rules: {
      "max-lines": ["warn", lines(450)],
      "readability/max-lines-hard": ["error", lines(700)],
      complexity: ["warn", 20],
      "max-depth": ["warn", 4]
    }
  },
  {
    /* Shared helpers have one definition (AUD-150, docs/DECISIONS.md AR-CQS-2): import them from
       src/common/utils (names, amounts, counts, lists, numbers, dates and times, text),
       common/database/sql.js, common/export/csv.js, common/messaging/phone.js,
       common/validation/schemas.js or academics/shared instead of writing a module copy */
    files: ["src/modules/**/*.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: [
            "Program > VariableDeclaration > VariableDeclarator",
            "Program > ExportNamedDeclaration > VariableDeclaration > VariableDeclarator",
            "Program > FunctionDeclaration",
            "Program > ExportNamedDeclaration > FunctionDeclaration"
          ]
            .map(node => `${node}[id.name=${SHARED_HELPERS}]`)
            .join(", "),
          message: "This helper is shared: import it (see the comment on this rule in eslint.config.js)"
        }
      ]
    }
  },
  {
    files: ["scripts/**/*.js", "test/**/*.js"],
    rules: { "no-console": "off" }
  }
];
