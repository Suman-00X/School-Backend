# Admin console (school onboarding)

System admins own the platform, onboard schools (tenants) and charge them. They use the admin
console at `/adminConsole` in the web app. A visit to `/adminConsole` on the API host
redirects to the web app.

The console opens only with a system admin's session cookie. Without one, it shows the system
admin sign-in. School accounts can never open it, and a system admin's session opens nothing
inside a school.

Each school is onboarded with:

- its details
- the number of students it is charged for
- its first administrator
- the modules it uses

A school sees and uses only its switched-on modules. The others are:

- missing from its navigation
- "not found" if their pages are opened directly
- refused by their endpoints with 403 "This module is not switched on for your school"

## Set up

1. Apply the platform migrations `0002_school_onboarding` to `0005_school_lifecycle` (with every
   school's migrations, as always):

   ```sh
   npm run db:migrate
   ```

   | Platform migration | Adds |
   | --- | --- |
   | `0002_school_onboarding` | `platform_admins`; `platform_tenants.enabled_modules` and `student_count` |
   | `0003_system_admin_totp` | the authenticator secret (encrypted), recovery-code digests and the last accepted code step on `platform_admins` |
   | `0004_platform_audit_log` | `platform_audit_log` and the trigger that refuses UPDATE, DELETE and TRUNCATE on it |
   | `0005_school_lifecycle` | suspension, deletion and former-code columns on `platform_tenants`; `platform_school_exports`; `platform_tenant_tombstones` |

   Run this **before** restarting a server on this code: the server reads the new columns on
   every request. No school migration is needed.

2. Create the first system admin. The password is generated and printed once, or read from
   `SYSTEM_ADMIN_PASSWORD` (there is no `--password` flag: it would land in the shell history).
   Run it again for the same email to set a new password; that also signs the admin out
   everywhere and re-enables a disabled admin.

   ```sh
   npm run platform:admin -- --email owner@example.com --name "Asha Rao"
   npm run platform:admin -- --email owner@example.com --reset-2fa   # lost authenticator app
   npm run platform:admin -- --email owner@example.com --disable
   ```

3. Open `<web app>/adminConsole`, sign in with the password, and set up an authenticator app
   (any TOTP app: enter the key shown, or open the setup link on the phone). Save the ten
   recovery codes shown next: they are shown once.

## Sign-in and lockout

- **Two steps.** `POST /auth/login` checks the password and answers a 5-minute challenge plus
  which second factor comes next: `TOTP` (a code from the app) or `ENROL` (first sign-in, or
  after `--reset-2fa`: the answer carries the new secret and an `otpauth://` link). The
  session cookie is set only by `POST /auth/login/verify` (a code or a recovery code) or
  `POST /auth/totp/enrolment` (the first code from the new app, which also returns the
  recovery codes). Every system admin needs the app: there is no session without it.
- **Codes.** RFC 6238 (SHA-1, 30 seconds, 6 digits, one step of clock drift either way). Each
  code is accepted once. Recovery codes work once each; new ones (`POST /auth/recovery-codes`,
  with a current code) replace the old ones.
- **Lockout.** `PLATFORM_MAX_FAILED_LOGINS` (5) failures from one IP, or
  `PLATFORM_ACCOUNT_MAX_FAILED_LOGINS` (10) from anywhere, lock the account for
  `AUTH_LOCKOUT_MINUTES`. Counted per account (email case and spacing do not matter), in Redis
  when `REDIS_URL` is set, so every API instance shares the count. Codes have their own count.
- **Secrets** are encrypted with `DATA_ENCRYPTION_KEY` (`enc:v1`); recovery codes are stored as
  digests.

## Audit trail

Every console sign-in (and failed attempt and lockout), every change to a school and every
system admin change from the CLI is written to `platform_audit_log` in the platform database:
action, outcome, who (system admin, `cli:user@host`, or the platform itself), which school, IP,
browser and time. Nobody can change or remove an entry, not even the application's own
database role. The console shows it under **Audit trail**, and each school's page shows its
own entries. Actions inside an active school are also written to that school's own audit log as
"Platform: <email>".

Set-password links for a school's administrators go to the administrator's own email; when the
account has an Indian mobile number, an SMS (the registered `ACCOUNT_INVITE` template) tells
them the link is in their email. The console and the API answer say only where the invitation
went; they never show the link.

## Suspend, export, delete and re-code

| Action | Console (school page) | CLI |
| --- | --- | --- |
| Suspend | Access → Suspend school (with a reason) | `npm run school:suspend -- --code GVS --reason "…"` |
| Resume | Access → Resume school | `npm run school:suspend -- --code GVS --resume` |
| Export | Data export → Export now, then Download | `npm run school:export -- --code GVS` |
| Delete | Delete school… (suspended first; type the code) | `npm run school:delete -- --code GVS --confirm GVS` |
| Cancel a deletion | Delete school → Cancel deletion | `npm run school:delete -- --code GVS --cancel` |
| Re-code | School code → Change | `npm run school:recode -- --code GVS --new GVPS` |
| Deleted schools | Deleted schools | `npm run school:delete -- --list` |

- **Suspend.** The school's users are told "This school's access is suspended — contact your
  school office." when they sign in with the right password (a wrong one still gets the usual
  answer) and on their next request. Every session ends, and tokens from before the
  suspension stay dead after a resume. The school's background jobs wait (re-queued every 6
  hours, dropped after 60 days); scheduled work skips it. Nothing is deleted.
- **Export.** A background job writes one `.tar.gz`: every PostgreSQL table as CSV (one
  consistent snapshot), every MongoDB collection as JSON lines, every uploaded file, and
  `manifest.json` with row counts and SHA-256 sums. Encrypted fields are decrypted; password
  hashes, secrets and digests are left out. It is stored under `platform-exports/` in the file
  storage, downloaded through a link that lasts `PLATFORM_EXPORT_LINK_MINUTES` (10), and removed
  after `PLATFORM_EXPORT_RETENTION_DAYS` (7). Each link issued is in the audit trail.
- **Delete.** Two steps. First the confirmation: the school must be suspended, the operator types
  its code, and an export made since the suspension must exist, unless the operator chooses to
  delete without one and gives a reason. The deletion is then due
  `PLATFORM_DELETION_GRACE_DAYS` (14) later and can be cancelled until then. On the date
  (hourly job, or `npm run school:delete -- --run-due`) the school's PostgreSQL and MongoDB
  databases, its files and its registry entry are removed, and a tombstone (code, name, dates,
  who asked, which export) is kept. Consent records and every other record go with the
  databases.
- **Re-code.** The new code is used for sign-in and links. The old code keeps working as a
  former code and is never given to another school. The databases keep their names.

## Tenants list

The list covers every school on the platform. It offers:

- **Search** by name or code.
- **Status tabs** with counts: All, Active, Suspended.
- **Module filter:** schools that have a given module switched on. Older schools count as having
  every module.
- **Sort:** newest, oldest, name, or most students.
- **Pages** of 20.

The filters are kept in the URL, so a link or a refresh keeps them.

## Number of students

- **At onboarding:** the number of students is required, as a whole number from 1 to 1,000,000.
  It is stored in the platform registry (`platform_tenants.student_count`), next to the modules,
  so billing never has to open each school's database.
- **On the school's page:** the console shows two figures:
  - "Charged for": the declared number, which can be changed.
  - "On the roll now": the students in the school's own database, counted live.
- **Over the count:** the console warns when the school has more students than it is charged
  for. Nothing is blocked.
- **Older schools:** schools onboarded before this change have no number. They show "—" until
  one is set.

## Modules

- **Always included (core):** Academics, People (users), Administration, My school (portal), Privacy
  (notices, consent, erasure: statutory).
- **Switchable:** Finance, Messages, Reports, Files, Library, Transport, Hostel, HR & payroll,
  Inventory, Helpdesk (with the family helpdesk pages, `portal.helpdesk.*`).
- **Fee pages belong to Finance,** wherever they live: the family fee pages (`portal.fees.*`) and
  the fee dashboard and export (`reports.*.fees`).
- **`enabled_modules = NULL` means every module.** Schools created before this change, and
  schools made with `npm run school:create`, keep every module.
- **Switching a module off keeps its records.** Switching it on again brings them back.
- **Scheduled jobs** (late fees, library circulation, reminders) skip schools that have the job's
  module switched off.

## API (`/api/v1/platform`, system admin session cookie)

Every change, sign-in included, needs `X-Requested-With: XMLHttpRequest`.

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/auth/login` | Step 1, the password. Returns `{ secondFactor: "TOTP" \| "ENROL", challenge, expiresAt, enrolment? }`. Public, rate-limited. |
| POST | `/auth/login/verify` | Step 2: `{ challenge, code }` or `{ challenge, recoveryCode }`. Sets the cookie; returns `{ systemAdmin, expiresAt }`. Public. |
| POST | `/auth/totp/enrolment` | First sign-in: `{ challenge, code }` from the new app. Sets the cookie; returns the recovery codes, once. Public. |
| GET | `/auth/me` | The signed-in system admin, with `twoFactorEnabledAt` and `recoveryCodesLeft`. 401 when nobody is signed in. |
| POST | `/auth/recovery-codes` | `{ code }`: ten new recovery codes; the old ones stop working |
| POST | `/auth/logout` | Ends every session of the admin and clears the cookie |
| GET | `/modules` | The module catalogue |
| GET | `/schools?search=&status=&module=&sort=&page=&limit=` | The tenants list. `meta` holds `total`, `totalPages` and `statusCounts`. |
| GET | `/schools/code-availability?code=` | Whether a school code is free (former codes are not) |
| POST | `/schools` | Onboard a school. Body: `{ school: { …, studentCount }, admin, modules }`. Returns `{ school, invitation: { sentTo, sent, expiresAt } }`. |
| GET | `/schools/:id` | One school: profile, administrators, module states, `studentCount`, `enrolledStudents`, `suspendedAt`, `suspensionReason`, `deletion`, `formerCodes` |
| PATCH | `/schools/:id` | `{ studentCount }` |
| PUT | `/schools/:id/modules` | `{ modules: [...] }`: the full list of switched-on add-on modules |
| POST | `/schools/:id/admins/:userId/invitations` | Send a pending administrator a new set-password link (by email, with an SMS saying so); returns where it went |
| POST / DELETE | `/schools/:id/suspension` | Suspend (`{ reason }`) / resume |
| POST / GET | `/schools/:id/exports` | Ask for an export (202) / list them |
| GET | `/schools/:id/exports/:exportId` | One export: status, size, SHA-256, contents |
| POST | `/schools/:id/exports/:exportId/download-link` | A link that lasts `PLATFORM_EXPORT_LINK_MINUTES` |
| POST / DELETE | `/schools/:id/deletion` | Confirm (`{ confirmCode, reason?, overrideExport?, overrideReason? }`) / cancel |
| PUT | `/schools/:id/code` | `{ code, confirmCode }` (the current code) |
| GET | `/deleted-schools` | Tombstones of deleted schools |
| GET | `/audit-log?schoolId=&systemAdminId=&action=&outcome=&from=&to=&page=&limit=` | The platform audit trail, newest first. `action` ending in `.` matches a family (`school.`). |

## For review

1. **No hard limit on students.** Admitting students past the declared number is not blocked;
   the console only warns. Say if admissions should stop at the limit, or if the limit should
   count active students only.
2. **No "enter the school" support session.** A system admin cannot open a school's app as
   that school; support happens through the school's own administrators. A time-boxed,
   read-only, audited support session could be added (the action name `school.enter` is kept for it).
3. **Admin phone is optional.** The school's contact email, phone and address are required. For
   the administrator, the first name, last name and email are required.
4. **Module manager roles.** Accounts with a role such as Librarian can still be created while
   that module is off; they simply see nothing of it.
5. **Export encryption.** Exports are protected by access (short-lived links, bucket
   encryption, 7-day removal), not by a password on the archive. Say if exports should be
   encrypted for the school (a password channel would be needed).
6. **`school:create` CLI.** The CLI still creates schools with every module and no student
   number. A `--modules` and `--students` option can be added.
7. **Open tabs.** A school user's open tab picks up a module change after a reload, or the next
   time the app re-reads access (at most every 2 minutes). Their API calls are refused
   immediately, whatever the tab shows.
