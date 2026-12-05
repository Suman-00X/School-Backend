/* End-to-end suite: one API instance on real PostgreSQL + MongoDB (in-memory),
   exercised over HTTP. Suites run in the order of test/suites/index.js and share state
   through `world`; each declares the suites whose data it uses (`requires`), so one suite can
   run alone with its prerequisites: SUITES=55-fee-billing npm test, or
   npm run test:e2e -- --suite 55-fee-billing (test/helpers/suite-plan.js). */
import { after, before } from "node:test";
import { startHarness, stopHarness } from "./helpers/harness.js";
import { redisSkipReason, startTestRedis, stopTestRedis } from "./helpers/redis.js";
import { checkTracedDependencies, planSuites, tracing } from "./helpers/suite-plan.js";

const plan = planSuites();
if (process.env.SUITES) {
  const prerequisites = plan.filter(suite => !suite.selected).map(suite => suite.id);
  console.log(
    `Suites: ${plan
      .filter(suite => suite.selected)
      .map(suite => suite.id)
      .join(", ")}${prerequisites.length ? ` (after their prerequisites ${prerequisites.join(", ")})` : ""}`
  );
}

/* A real Redis for the BullMQ and shared-state suites: TEST_REDIS_URL, or a throwaway
   redis-server when one is installed (set before the suites load: they read it then) */
const redis = await startTestRedis();
if (!redis.url) console.warn(`Redis suites skipped: ${redisSkipReason()}`);

before(startHarness, { timeout: 240_000 });
after(stopHarness);
after(stopTestRedis);

/* TRACE_SUITE_DEPS=1: fail when a suite reads `world`/`h.tokens` values from a suite it does
   not require (only meaningful on a full run) */
if (tracing)
  after(() => {
    const { problems, file } = checkTracedDependencies();
    console.log(`Suite dependency trace: ${file}`);
    if (problems.length) throw new Error(`Undeclared suite dependencies:\n${problems.join("\n")}`);
  });

for (const suite of plan) await import(`./suites/${suite.id}.suite.js`);
