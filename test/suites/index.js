/* Every e2e suite, in the order `npm test` runs them (test/e2e.test.js).

   Suites share state: values an earlier suite created are read from `world` and `h.tokens`
   (test/helpers/harness.js), and some read rows an earlier suite wrote. `requires` lists the
   suites whose data a suite uses directly; running one suite alone (SUITES=<id> or
   npm run test:e2e -- --suite <id>) runs everything it requires, transitively, first and in
   this order. A suite with no `requires` runs on the two fresh schools of the harness (or its
   own data, test/helpers/fixtures.js). `TRACE_SUITE_DEPS=1 npm test` checks the declarations
   against what the suites actually read. A new suite goes here, with its `requires`. */
export const suites = [
  { id: "01-framework" },
  { id: "02-users" },
  { id: "03-academics", requires: ["02-users"] },
  { id: "04-exams-marks", requires: ["02-users", "03-academics"] },
  { id: "05-core-academics", requires: ["02-users", "03-academics", "04-exams-marks"] },
  { id: "06-portal-imports", requires: ["02-users", "03-academics", "05-core-academics"] },
  { id: "07-finance-communication", requires: ["02-users", "03-academics", "06-portal-imports"] },
  {
    id: "08-reports-administration",
    requires: ["02-users", "03-academics", "04-exams-marks", "06-portal-imports", "07-finance-communication"]
  },
  { id: "09-files-homework", requires: ["02-users", "03-academics", "04-exams-marks"] },
  { id: "09b-module-managers", requires: ["02-users"] },
  { id: "10-library", requires: ["02-users", "03-academics"] },
  { id: "11-transport", requires: ["02-users", "03-academics", "06-portal-imports"] },
  { id: "12-hostel", requires: ["02-users", "03-academics", "06-portal-imports"] },
  { id: "13-inventory", requires: ["02-users", "03-academics"] },
  { id: "14-hr", requires: ["02-users", "03-academics", "05-core-academics"] },
  { id: "15-results", requires: ["02-users", "03-academics", "04-exams-marks"] },
  { id: "16-auth", requires: ["02-users", "03-academics"] },
  { id: "17-finance-plans", requires: ["02-users", "03-academics", "07-finance-communication"] },
  { id: "18-refunds", requires: ["02-users", "03-academics", "07-finance-communication"] },
  { id: "18b-payment-controls", requires: ["02-users", "03-academics", "07-finance-communication"] },
  {
    id: "19-ledger",
    requires: ["02-users", "03-academics", "07-finance-communication", "16-auth", "17-finance-plans", "18-refunds"]
  },
  { id: "20-tenancy", requires: ["03-academics"] },
  {
    id: "21-access",
    requires: ["02-users", "03-academics", "09b-module-managers", "11-transport", "13-inventory", "14-hr", "16-auth"]
  },
  { id: "22-attendance-modes", requires: ["02-users", "03-academics", "04-exams-marks", "05-core-academics"] },
  { id: "23-owners-handover", requires: ["02-users", "03-academics", "09b-module-managers"] },
  {
    id: "24-activity-logs",
    requires: ["02-users", "03-academics", "09b-module-managers", "16-auth", "23-owners-handover"]
  },
  { id: "25-login-directory", requires: ["06-portal-imports"] },
  {
    id: "26-canonical-names",
    requires: ["01-framework", "03-academics", "07-finance-communication", "12-hostel", "16-auth"]
  },
  { id: "27-admission-roll-numbers", requires: ["01-framework", "02-users", "03-academics", "16-auth"] },
  { id: "28-scheduling" },
  { id: "29-subject-codes", requires: ["03-academics", "04-exams-marks", "16-auth"] },
  { id: "31-admit-cards", requires: ["03-academics", "04-exams-marks"] },
  { id: "32-substitutions", requires: ["02-users", "03-academics", "05-core-academics", "22-attendance-modes"] },
  {
    id: "33-nep",
    requires: ["02-users", "03-academics", "04-exams-marks", "05-core-academics", "15-results", "16-auth"]
  },
  { id: "34-behaviour", requires: ["02-users", "03-academics", "16-auth"] },
  {
    id: "35-certificates",
    requires: ["02-users", "03-academics", "04-exams-marks", "05-core-academics", "09b-module-managers", "16-auth"]
  },
  { id: "36-student-leaves", requires: ["02-users", "03-academics", "16-auth"] },
  { id: "38-diary", requires: ["02-users", "03-academics", "16-auth"] },
  { id: "39-low-attendance", requires: ["02-users", "03-academics", "05-core-academics", "16-auth"] },
  { id: "40-helpdesk", requires: ["02-users", "03-academics", "09b-module-managers", "16-auth"] },
  { id: "42-need-to-know", requires: ["02-users", "03-academics", "09b-module-managers", "16-auth"] },
  { id: "43-account-lifecycle", requires: ["02-users", "03-academics"] },
  { id: "44-marks-scope", requires: ["02-users", "03-academics", "04-exams-marks", "16-auth"] },
  { id: "45-role-policies", requires: ["02-users", "03-academics", "09b-module-managers", "16-auth"] },
  { id: "46-read-audit", requires: ["02-users", "03-academics", "04-exams-marks"] },
  { id: "47-format-safety", requires: ["03-academics"] },
  { id: "42-list-sorting", requires: ["06-portal-imports", "07-finance-communication", "10-library", "13-inventory"] },
  { id: "41-operations" },
  { id: "42-privacy", requires: ["02-users", "03-academics", "09b-module-managers", "16-auth"] },

  { id: "41-database-resilience", requires: ["02-users", "03-academics", "07-finance-communication", "28-scheduling"] },
  {
    id: "42-data-integrity",
    requires: ["02-users", "03-academics", "07-finance-communication", "28-scheduling", "35-certificates"]
  },
  { id: "42-jobs-outbox" },
  { id: "43-jobs-bullmq" },
  { id: "44-shared-state" },
  { id: "45-http" },
  { id: "46-config" },
  { id: "59-environments" },
  { id: "28-platform-onboarding" },
  { id: "48-platform-sign-in" },
  { id: "49-platform-audit" },
  { id: "50-school-lifecycle" },
  { id: "51-heavy-work", requires: ["03-academics", "07-finance-communication", "16-auth", "22-attendance-modes"] },
  { id: "53-messaging", requires: ["03-academics", "16-auth"] },
  { id: "52-family-sign-in", requires: ["03-academics"] },
  { id: "54-migration-imports", requires: ["02-users", "03-academics"] },
  { id: "55-fee-billing", requires: ["02-users", "03-academics", "16-auth"] },
  /* keep last of the feature suites */
  { id: "99-year-end", requires: ["02-users", "03-academics", "04-exams-marks", "06-portal-imports", "16-auth"] },
  /* Every endpoint × every kind of user, on the data the suites above created */
  { id: "30-api-matrix", requires: ["02-users", "03-academics", "09b-module-managers", "28-scheduling", "33-nep"] },
  /* On a third, fully seeded school (test/helpers/seeded-school.js): access as intended,
     families and schools kept apart, teachers kept to their own classes (AUD-025) */
  { id: "60-expected-access" },
  { id: "61-cross-family" },
  { id: "62-cross-school" },
  { id: "63-teacher-scope" },
  /* Production adapters and paths against local stand-ins (AUD-026) */
  { id: "64-storage-s3" },
  { id: "65-messaging-drivers" },
  { id: "66-gateway-refunds" },
  { id: "67-upgrade-migrations" },
  { id: "68-process-lifecycle" },
  /* Every job the API can enqueue has a handler in the worker (AR-CQB-5) */
  { id: "69-job-registry" },
  /* Tracing (OpenTelemetry, in a child process), alert rules and the dashboard (AR-CQO) */
  { id: "70-observability" },
  /* Families and borrowers get the family view of staff records (AR-CQF-1) */
  {
    id: "71-family-views",
    requires: ["02-users", "03-academics", "07-finance-communication", "09b-module-managers", "10-library"]
  },
  /* Security headers, CORS, size and type limits, errors without internals (AUD-094) */
  { id: "72-http-hardening" },
  /* Success paths of routes no other suite got a 2xx from (AUD-093, --route-coverage) */
  { id: "73-route-success", requires: ["02-users", "03-academics", "16-auth", "40-helpdesk"] },
  /* The home cards' counts in one read, each under its list's permission (AUD-155) */
  {
    id: "74-home-counts",
    requires: ["02-users", "03-academics", "07-finance-communication", "09b-module-managers", "16-auth"]
  },
  /* keep last: every answer above was checked against its route's response schema (AUD-174) */
  { id: "97-response-contract" }
];
