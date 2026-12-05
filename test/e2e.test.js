/* End-to-end suite: one API instance on real PostgreSQL + MongoDB (in-memory),
   exercised over HTTP. Suites run in order and share state through `world`. */
import { after, before } from "node:test";
import { startHarness, stopHarness } from "./helpers/harness.js";
import { redisSkipReason, startTestRedis, stopTestRedis } from "./helpers/redis.js";

/* A real Redis for the BullMQ and shared-state suites: TEST_REDIS_URL, or a throwaway
   redis-server when one is installed (set before the suites load: they read it then) */
const redis = await startTestRedis();
if (!redis.url) console.warn(`Redis suites skipped: ${redisSkipReason()}`);

before(startHarness, { timeout: 240_000 });
after(stopHarness);
after(stopTestRedis);

await import("./suites/01-framework.suite.js");
await import("./suites/02-users.suite.js");
await import("./suites/03-academics.suite.js");
await import("./suites/04-exams-marks.suite.js");
await import("./suites/05-core-academics.suite.js");
await import("./suites/06-portal-imports.suite.js");
await import("./suites/07-finance-communication.suite.js");
await import("./suites/08-reports-administration.suite.js");
await import("./suites/09-files-homework.suite.js");
await import("./suites/09b-module-managers.suite.js");
await import("./suites/10-library.suite.js");
await import("./suites/11-transport.suite.js");
await import("./suites/12-hostel.suite.js");
await import("./suites/13-inventory.suite.js");
await import("./suites/14-hr.suite.js");
await import("./suites/15-results.suite.js");
await import("./suites/16-auth.suite.js");
await import("./suites/17-finance-plans.suite.js");
await import("./suites/18-refunds.suite.js");
await import("./suites/18b-payment-controls.suite.js");
await import("./suites/19-ledger.suite.js");
await import("./suites/20-tenancy.suite.js");
await import("./suites/21-access.suite.js");
await import("./suites/22-attendance-modes.suite.js");
await import("./suites/23-owners-handover.suite.js");
await import("./suites/24-activity-logs.suite.js");
await import("./suites/25-login-directory.suite.js");
await import("./suites/26-canonical-names.suite.js");
await import("./suites/27-admission-roll-numbers.suite.js");
await import("./suites/28-scheduling.suite.js");
await import("./suites/29-subject-codes.suite.js");
await import("./suites/31-admit-cards.suite.js");
await import("./suites/32-substitutions.suite.js");
await import("./suites/33-nep.suite.js");
await import("./suites/34-behaviour.suite.js");
await import("./suites/35-certificates.suite.js");
await import("./suites/36-student-leaves.suite.js");
await import("./suites/38-diary.suite.js");
await import("./suites/39-low-attendance.suite.js");
await import("./suites/40-helpdesk.suite.js");
await import("./suites/42-need-to-know.suite.js");
await import("./suites/43-account-lifecycle.suite.js");
await import("./suites/44-marks-scope.suite.js");
await import("./suites/45-role-policies.suite.js");
await import("./suites/46-read-audit.suite.js");
await import("./suites/47-format-safety.suite.js");
await import("./suites/42-list-sorting.suite.js");
await import("./suites/41-operations.suite.js");
await import("./suites/42-privacy.suite.js");

await import("./suites/41-database-resilience.suite.js");
await import("./suites/42-data-integrity.suite.js");
await import("./suites/42-jobs-outbox.suite.js");
await import("./suites/43-jobs-bullmq.suite.js");
await import("./suites/44-shared-state.suite.js");
await import("./suites/45-http.suite.js");
await import("./suites/46-config.suite.js");
await import("./suites/59-environments.suite.js");
await import("./suites/28-platform-onboarding.suite.js");
await import("./suites/48-platform-sign-in.suite.js");
await import("./suites/49-platform-audit.suite.js");
await import("./suites/50-school-lifecycle.suite.js");
await import("./suites/51-heavy-work.suite.js");
await import("./suites/53-messaging.suite.js");
await import("./suites/52-family-sign-in.suite.js");
await import("./suites/54-migration-imports.suite.js");
await import("./suites/55-fee-billing.suite.js");
/* keep last of the feature suites */
await import("./suites/99-year-end.suite.js");
/* Every endpoint × every kind of user, on the data the suites above created */
await import("./suites/30-api-matrix.suite.js");
/* On a third, fully seeded school (test/helpers/seeded-school.js): access as intended,
   families and schools kept apart, teachers kept to their own classes (AUD-025) */
await import("./suites/60-expected-access.suite.js");
await import("./suites/61-cross-family.suite.js");
await import("./suites/62-cross-school.suite.js");
await import("./suites/63-teacher-scope.suite.js");
/* Production adapters and paths against local stand-ins (AUD-026) */
await import("./suites/64-storage-s3.suite.js");
await import("./suites/65-messaging-drivers.suite.js");
await import("./suites/66-gateway-refunds.suite.js");
await import("./suites/67-upgrade-migrations.suite.js");
await import("./suites/68-process-lifecycle.suite.js");
/* Families and borrowers get the family view of staff records (AR-CQF-1) */
await import("./suites/71-family-views.suite.js");
/* keep last: every answer above was checked against its route's response schema (AUD-174) */
await import("./suites/97-response-contract.suite.js");
