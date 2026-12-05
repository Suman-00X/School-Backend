import { defineConfig } from "drizzle-kit";

/* The platform database (school registry and the admin console's own tables):
   `npm run db:generate:platform`. Platform tables live in `*.registry.js` files so the school
   config (drizzle.config.js, `models/*.schema.js`) never puts them in a school's database. */
export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/common/tenancy/registry.schema.js", "./src/modules/platform/*/models/*.registry.js"],
  out: "./migrations-platform",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
  strict: true
});
