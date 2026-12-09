# API Guide (v1)

Base URL: `/api/v1`. Every endpoint needs `Authorization: Bearer <access token>` (see [Authentication](#authentication)), except:
- sign-in, token refresh and the password-link endpoints under `/auth`
- `GET /health` and `GET /ready`
- the API docs
- signed file downloads
- the payment webhook (one per school), verified with that school's webhook secret
- the admin console (`/api/v1/platform`), which uses a system admin's session cookie and authenticator app instead: see [ONBOARDING.md](ONBOARDING.md)

- **All endpoints** (generated from the code, always current): [ENDPOINTS.md](ENDPOINTS.md). There are 300+, each with its roles.
- **Request and response schemas:** [openapi.json](openapi.json) (OpenAPI 3.1), also served as `GET /api/v1/openapi.json` and interactively at **`/api/docs`** in development (in production only with `API_DOCS=on`: the document lists every endpoint with its permission and roles). See [The API contract](#the-api-contract-openapi).
- **Changes and deprecations:** [API_CHANGELOG.md](API_CHANGELOG.md).
- This page covers the rules every endpoint follows, plus the main workflows.

## Contents

- [Authentication](#authentication)
- [Conventions](#conventions)
- [Responses and errors](#responses-and-errors)
- [Roles](#roles)
- [Activity logs](#activity-logs)
- [AI agent tools](#ai-agent-tools)
- [Modules](#modules)
- [Workflows](#workflows)

---

## Authentication

| Step | Request | Notes |
|---|---|---|
| Sign in | `POST /auth/login { email, password }` → 201, or 200 "Choose a school to continue" | 201 returns `accessToken` (JWT, 15 min), `refreshToken` (30 days), `user` and `school`. See [Signing in without a school code](#signing-in-without-a-school-code). A student or parent without an email sends `{ username, password }` instead |
| Sign in by mobile (families) | `POST /auth/otp-requests { phone }` → 202, then `POST /auth/otp-sessions { phone, code }` → 201, or 200 "Choose an account" | See [Families: mobile number, usernames and slips](#families-mobile-number-usernames-and-slips) |
| First sign-in slip | `POST /auth/sign-in-slips { userIds }` (office), then the person: `POST /auth/first-sign-in { username, code, password }` → 201 | For students and parents without a usable email |
| Call the API | `Authorization: Bearer <accessToken>` | |
| Stay signed in | `POST /auth/refresh { refreshToken }` → 200 | Returns a **new** refresh token every time. Store it and discard the old one: re-using an old one ends the session. A session not used for `SESSION_IDLE_MINUTES_STAFF` (30) minutes ends for employee roles (401 "You were signed out after 30 minutes without activity…"; `SESSION_IDLE_MINUTES_FAMILY`, default 0 = off, for students and parents); the answer's `idleTimeoutMinutes` says which applies |
| Sign out | `POST /auth/logout` | This device. `GET /auth/sessions` lists devices; `DELETE /auth/sessions/:id` signs one out |
| Browsers: refresh cookie | `X-Session-Cookie: 1` on sign-in and `POST /auth/refresh` (no body) | The web app's flow (AUD-044): the refresh token goes into an httpOnly, SameSite=Strict cookie sent only to `/api/v1/auth/refresh` (Secure outside plain-http development) and is left out of every body; the access token stays in page memory. A request that sends the cookie must carry the header (else 403), so another site cannot use it. `DELETE /auth/refresh` (with the header) signs out the cookie's session and clears it. `{ refreshToken }` in the body with the header moves an older stored token into the cookie. Clients without the header (scripts, agents, MCP) keep the body flow above |
| First password | `POST /auth/invitations { userIds }` (staff), then the person opens the emailed link → `POST /auth/password-resets { token, password }` | Links work once. Invitations last 7 days, resets 1 hour. The token is in the link's fragment (`/set-password?school=CODE#token=…`, never sent to a server); links sent before used `?token=`, which the web app still accepts |
| Forgot password | `POST /auth/password-reset-requests { email, schoolCode? }` → always 202 | The same answer whether or not the account exists. Without `schoolCode`, every school with an active account for the email sends its own link |
| Change password | `PATCH /auth/password { currentPassword, newPassword }` | Signs out your other devices |

**Passwords:** 8–128 characters, with at least one letter and one digit.

**Wrong credentials:** every kind (email, password, or a school without that account) gets the same 401: "The email or password is incorrect".

### Signing in without a school code

A person may have accounts in several schools with the same email. The platform keeps a **login directory** (which schools have an account for an email; it stores only a keyed digest of the email, never the address), so the client sends just the email and password:

1. `POST /auth/login { email, password }`. The password is checked in every school that has the email (at most 20).
2. Right in **one** school: `201`, signed in there (the same body as always).
3. Right in **several**: `200` with no session yet. Only schools where the password was right are listed; a school is never named before its password is verified:

   ```json
   { "success": true, "message": "Choose a school to continue",
     "data": { "chooseSchool": true,
       "schools": [ { "id": "…", "name": "Green Valley School", "code": "GVS", "role": "TEACHER", "logoUrl": null },
                    { "id": "…", "name": "Sunrise Public School", "code": "SPS", "role": "PARENT", "logoUrl": "https://…" } ] } }
   ```

   The client shows the list and calls `POST /auth/login { email, password, schoolId }` again with the chosen `id` → `201`. Keep the password in memory only until then. `logoUrl` is a short-lived link (1 hour) or `null`.
4. Right **nowhere**:
   - `403` `SCHOOL_SUSPENDED` "This school's access is suspended — contact your school office." when the password was right only in a school the platform has suspended (this comes before "disabled");
   - `403` "This account is disabled. Please contact the school office." when the password was right only for disabled accounts;
   - `429` (the lockout message) when a school could not be checked because its account is locked;
   - otherwise `401` "The email or password is incorrect" (also for an unknown email).

A disabled or locked account in one school never blocks signing in to another. Wrong guesses without a school count against the account in every school that has the email.

`schoolId` (or, for older clients, `schoolCode`) names the school and skips the search; send one of them, not both (`400`).

**Lockout and limits** (per school and account, AUD-046/AUD-049):
- 5 failed sign-ins from one IP lock that IP out of that account for 15 minutes (429); its further attempts are refused without counting anywhere else.
- From anywhere, past 5 failures each attempt waits a little longer (250 ms doubling, at most 4 s), and past 50 in the window new IPs are refused (429). IPs the account signed in from in the last 30 days are never refused for this, and resetting the password clears the count.
- A password that is right in one of the person's schools never counts as a failure in another.
- Sign-in by email alone checks at most 20 schools; a person in more gets a 401 that says to use the sign-in link from their school's email (it names the school).
- Sign-in and reset requests are rate-limited per IP and email.
- New passwords (reset, first sign-in, change) must be 8-128 characters with a letter and a digit, and not on the bundled list of common passwords (400 "password is too common and easy to guess…").

**Revocation:** an access token stops working at once when you sign out, reset your password, or an administrator deactivates the account.

### Families: mobile number, usernames and slips

Students and parents need no email (AUD-013): a parent needs an email **or** an Indian mobile number; a student neither. Staff keep signing in with their email.

- **One mobile number, one parent account.** A new parent with the number of an existing parent is refused (409 `PARENT_PHONE_TAKEN`, with the existing `userId`): link the existing parent instead (`{ parentId }` in the admission). A child may share a parent's number.
- **Sign-in by code:**
  1. `POST /auth/otp-requests { "phone": "98765 43210" }` → always `202 { expiresInSeconds, resendAfterSeconds }`, whether or not the number is known. Any usual way of writing an Indian mobile number is accepted (`+91…`, `0…`, spaces, dashes); anything else is 400. A 6-digit code is sent by SMS to a number with a family account that may sign in.
  2. `POST /auth/otp-sessions { phone, code }`:
     - one account → `201`, signed in (the same body as `/auth/login`);
     - several (a parent and a child, or a parent in two schools) → `200 { chooseAccount: true, accounts: [{ schoolId, schoolName, schoolCode, logoUrl, userId, firstName, lastName, role }] }` and no session: send the same `phone` and `code` again with the chosen `schoolId` and `userId` → `201`;
     - wrong or expired code → `401`; after 5 wrong codes the number is locked for 15 minutes (`429`, even with the right code).
  The code works once, for 5 minutes; a new request replaces it (at most 5 codes per number per 15 minutes, 30 seconds apart).
- **Usernames:** `PATCH /users/:userId { username }` (lowercase letters, digits, `.`, `_`, `-`; 3–40 characters; unique in the school). A slip gives one when the account has none (from its student or parent code).
- **First sign-in slips:** `POST /auth/sign-in-slips { userIds, reissue? }` (ADMIN, PRINCIPAL, STAFF) → `201 { school, signInUrl, slips: [{ userId, name, role, username, code, expiresAt }], skipped: [{ userId, name, reason }] }`. The codes (`XXXX-XXXX`, valid 14 days) are in this answer only: print them now. Staff, inactive accounts, students without their own sign-in and (without `reissue: true`) accounts that already have a password are skipped with the reason. The person signs in at `signInUrl`: `POST /auth/first-sign-in { username, code, password }` → `201`, signed in; the slip works once (422 otherwise).
- **How a person signs in:** `GET /auth/sign-in-methods` (yourself) and `GET /auth/sign-in-methods/:userId` (office) → `{ email, username, phone, hasPassword, methods: { emailPassword, usernamePassword, mobileCode }, phoneUsableForCode, studentLogin }`.
- **A student's own sign-in** is decided, in order, by the student's `studentLogin` (`CLASS` follows the class, `ALLOWED`, `NONE`), the class's `studentLogin` (true/false) and the parents' consent `STUDENT_LOGIN` (refused or withdrawn: off; with the privacy setting `studentLoginNeedsConsent`, it must be given). Off: no password sign-in (403), no code, no slip, no invitation, and the student's sessions end at their next refresh. Parents always follow the child through their own account.

---

## Conventions

| Topic | Rule |
|---|---|
| **Versioning** | The version is in the path (`/api/v1`). Breaking changes go to `/api/v2`, and v1 keeps working. A route that is going away is deprecated first (`Deprecation`, `Sunset` and `Link` headers, `deprecated: true` in the OpenAPI document) with at least 6 months' notice for separate clients: see the [deprecation policy](API_CHANGELOG.md#deprecation-policy). Every change a client can notice is in [API_CHANGELOG.md](API_CHANGELOG.md). |
| **Resources** | Plural nouns in kebab-case (`/academic-years`, `/teacher-assignments`), grouped by module (`/users/…`, `/academics/…`, `/finance/…`). |
| **Nesting** | Only for records that belong to one parent: `/academics/exams/:examId/papers`, `/library/books/:bookId/copies`. Records looked up from several sides are top-level, with filters (`/academics/enrollments?sectionId=`). |
| **Methods** | `GET` reads · `POST` creates · `PATCH` updates partially · `DELETE` removes or deactivates. `PUT` replaces a singleton as a whole: the school logo (`PUT /administration/settings/logo`) and the school's Razorpay keys (`PUT /finance/payment-settings`). |
| **Actions** | State changes that are not plain edits are `POST`s to an action sub-resource: `/exams/:id/result-publication`, `/invoices/:id/cancellation`, `/payroll-runs/:id/finalization`, `/loans/:id/return`. They return **200** with the updated resource. **201** is returned only when a new record is created (a payment, a transfer that creates a new allocation). Undoing an action is `DELETE` on the same sub-resource (`DELETE …/result-publication`, `DELETE …/archival`). |
| **IDs** | UUIDs. Invalid IDs are rejected with `400` before any lookup. |
| **Lists** | Paginated: `?page=` (default 1) and `?limit=` (default 20, max 100), plus filters per resource. `meta` holds the totals. |
| **Bulk** | `POST /<resource>/bulk` with `{ "<resource>": [ … ] }`. All-or-nothing. |
| **Academic year** | Year-scoped endpoints act on the school's current year. Send `X-Academic-Year-Id: <id>` to use another year. Archived years are read-only: writes return `409`. |
| **Input** | JSON (`application/json`), except uploads (`multipart/form-data`, field `file`). Unknown fields are ignored. `id`, `tenantId`, timestamps, `role` and `passwordHash` can never be set through a profile endpoint. |
| **Optional text** | An optional free-text field (notes, remarks, a description) is cleared with `null` in a `PATCH`; a blank value (`""`, only spaces) is stored and returned as `null`, never `""`. Leaving the field out keeps it. |
| **Caching** | Answers carry `Cache-Control: no-store` (and no `ETag`): they hold one user's school data. Downloads and exports set their own `no-store` too. |
| **Names and codes** | Names of master records (classes, subjects, fee heads, hostels, routes, leave types…) are trimmed and inner spaces collapsed ("Sports   Fee" → "Sports Fee"), and are unique **ignoring case**: "tuition" is refused when "Tuition" exists, with a 409 such as "A fee head named tuition already exists". Codes are upper-cased (`ma01` → `MA01`); subject codes are 2–10 letters, digits or `-`, starting with a letter. **Academic year names come from the dates**: `2026-27` for a year that runs into the next calendar year, `2026` for one within a calendar year. `yearName` may be left out; when sent it must equal that name (else 422). A year lasts at most 13 months, spans at most two calendar years, and may not share a day with another year of the school (409 naming it). **Classes are fixed levels**: send `{ "level": "GRADE_1" }` (NURSERY, LKG, UKG, GRADE_1 … GRADE_12; `GET /academics/classes/levels` lists them with the ones already created). `className` and `classOrder` are derived (Nursery 1, LKG 2, UKG 3, Class n = n + 3); older clients may send `{ "className": "Class 1" }` ("grade 1", "Std 1", "I" work too; anything else is a 400 "must be one of Nursery, LKG, UKG, Class 1 … Class 12"), and a sent `classOrder` is ignored. A class's level can change only while it has no sections. **Bulk** requests refuse items that repeat each other with a field-level 400 (`sections.1.sectionName repeats sections.0 in this request`). |
| **Dates and money** | Dates are `"YYYY-MM-DD"`. "Today" means today in the school's time zone (settings). Money is a JSON number in the school's currency, with at most 2 decimals. |
| **Files** | Uploads are checked for type, size and content signature. Downloads are never direct: endpoints return a **signed link valid for 15 minutes** (`…/download-url`). |
| **Exports** | Report and list exports take `?format=xlsx` (default) or `?format=csv`. CSV is UTF-8 with a BOM, with spreadsheet-formula injection neutralised. Report cards, receipts and payslips are available as PDF (`…/pdf`). |
| **Tracing** | Every response carries `X-Request-Id`, and you may send your own. Error bodies repeat it, so support can find the log line. |
| **Rate limits** | Signed-in requests: 1,200 per 15 minutes per user (`RATE_LIMIT_USER_MAX`); without a valid token: 1,000 per 15 minutes per IP (`RATE_LIMIT_MAX`); stricter limits on sign-in and reset requests; `/health`, `/ready` and `/metrics` are not limited. See the `RateLimit` headers. |

---

## Responses and errors

### Success

```json
{
  "success": true,
  "message": "Classes retrieved successfully",
  "data": [{ "id": "…", "className": "Class 1" }],
  "meta": { "page": 1, "limit": 20, "total": 42, "totalPages": 3 }
}
```

`message` is written for people, for example "Book issued to Asha Rao. Due 2026-11-02", and can be shown to users as is.

### Error

```json
{
  "success": false,
  "message": "Invalid request: email must be a valid email; lastName is required",
  "error": {
    "code": "VALIDATION_ERROR",
    "requestId": "5b0c…",
    "details": [
      { "location": "body", "field": "email", "message": "must be a valid email" },
      { "location": "body", "field": "lastName", "message": "is required" }
    ]
  }
}
```

| Status | `error.code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Malformed request (invalid JSON, bad header, file of the wrong type) |
| 400 | `VALIDATION_ERROR` | Body, query or params fail validation; `details` lists each problem |
| 401 | `UNAUTHORIZED` | Missing, invalid, expired or revoked token; wrong credentials at sign-in |
| 403 | `FORBIDDEN` | Your role may not do this, a teacher acts outside the sections they teach, or the attendance register is locked |
| 403 | `SCHOOL_SUSPENDED` | The platform has suspended the school: "This school's access is suspended — contact your school office." Every token of the school gets it (sign the person out with the message); sign-in gives it only after a right password, and tokens from before the suspension stay invalid after it is lifted |
| 404 | `NOT_FOUND` | The resource in the URL does not exist, belongs to another school, or is not visible to you (for example, another family's child). Also returned for unknown routes |
| 409 | `CONFLICT` | Duplicate, or the resource's state forbids it: already exists, already graded, already finalized, archived year, seat or bed taken |
| 422 | `UNPROCESSABLE_ENTITY` | Valid input that breaks a business rule ("Route R1 is full (40 of 40 seats)") |
| 429 | `TOO_MANY_REQUESTS` | Rate limit exceeded, or the account is temporarily locked after failed sign-ins |
| 500 | `INTERNAL_ERROR` | Unexpected failure. No internal details are returned; quote the `requestId` |

Clients should branch on `error.code` and `details[].field`, and display `message`. Messages are in English; localising by code is described in [OPERATIONS.md](OPERATIONS.md#design-note-languages-i18n).

### The API contract (OpenAPI)

One document describes every endpoint, generated from the code so it cannot drift: `docs/openapi.json` (`npm run docs:openapi`; the same document is served at `GET /api/v1/openapi.json`). The web app's TypeScript types are generated from it (School-Frontend `npm run api:types`).

- **Requests:** path, query and body schemas come from each route's zod validators (`validate()`); what a client may send is exactly what the API accepts.
- **Who may call it:** `x-permission` on each operation gives the permission key and the built-in roles that hold it (a school may also grant it through operator roles, module ownership or its role policy). Public routes have `security: []`; the admin console's routes use the `systemAdminSession` cookie instead of the bearer token.
- **Responses:** routes that declare their answer (`responds()`, schemas in each submodule's `validators/<name>.responses.js`) document the success envelope with a typed `data` (and `meta` for paginated lists); shared shapes are named under `components/schemas` (`Student`, `Invoice`, …). The other routes document the generic envelope (`components/schemas/Success`, `data` not described yet); `npm run docs:openapi -- --generic` lists them. Errors always use `components/schemas/Error`.
- **Kept honest:** in the test run every 2xx answer of a route with a response schema is checked against it, and the e2e suite (97) fails on any mismatch and on a stale `docs/openapi.json`; CI also regenerates the file and fails on a difference.

After changing a route's validator or response schema: `npm run docs:openapi`, commit `docs/openapi.json`, then in School-Frontend `npm run api:types` and commit its copy and the generated types.

---

## Roles

An access token carries `{ userId, tenantId, role, sid }`. Each endpoint allows a fixed set of roles, listed in [ENDPOINTS.md](ENDPOINTS.md), plus, in the add-on modules, anyone granted its permission by an operator role or module ownership ([below](#module-owners-and-operators)). Some data is also limited to the records a person is linked to.

| Role | Who | Scope |
|---|---|---|
| `ADMIN` | School administrator | Everything, including privileged accounts, settings, audit log, archiving |
| `PRINCIPAL` | Head of school | Academic management and approvals (leave, fine waivers). Reads most other areas |
| `ACCOUNTANT` | Fees and payroll | Fees, payments, concessions, payroll, financial reports |
| `STAFF` | Office | Admissions, parents, enrollments, attendance of staff, library, transport, hostel, inventory |
| `TEACHER` | Teacher | Only the sections they teach this year (class teacher, deputy or subject teacher), see below |
| `STUDENT` | Student | `/me`: own timetable, attendance, homework (and submitting it), results, fees, library, transport, hostel |
| `PARENT` | Parent/guardian | `/me`: the same, for **linked children only**; pays fees online |

**Staff records** (`/users/staff`: list, view, add, edit, `DELETE /users/staff/:staffId` to deactivate) are ADMIN's and HR_MANAGER's, not the principal's (owner decision 2026-12-05). The HR manager gets 403 adding, editing or deactivating an administrator, principal or HR manager; role changes (`PUT /users/:userId/role`) stay ADMIN's.

**What a teacher reaches.** "My sections" means the sections **of the current academic year** where the teacher is class teacher or deputy class teacher, plus the sections where they teach a subject. Last year's sections, with their students and records, are outside it: lists leave them out, and naming one gives 403 (a student, 404). ADMIN and PRINCIPAL see every year.

| Area | Teacher can |
|---|---|
| Students | List and view students of their sections, with their parents' contacts. Any other student is 404. A subject teacher sees every student of the section they teach in |
| Attendance | Daily and forenoon/afternoon registers: the class teacher or the deputy. Period registers: the slot's timetabled teacher, or **any teacher of the section** (its subject teachers, class teacher or deputy), who then stands in as a substitute; with nobody of the section to cover it, the class teacher or deputy marks the period **free**. Outside their sections: nothing (403). The one exception is a teacher timetabled in a section without teaching a subject there: they open and take the register of their own period. Cover screen: their own sections. Missing registers: the ones they answer for |
| Marks, homework | Their subjects in their sections (the class teacher: every subject of their section; a deputy: only the subjects they are assigned) |
| Report cards | Class teacher of the section only (not the deputy), including PDFs, snapshots and scheme results |
| Timetable | Their own, and their section's if they are its class teacher or deputy |
| Academics | Sections, classes, subjects and assignments of their sections. Years, periods, grade scales, calendar and exams are visible to all |
| Years | "My sections" are the current academic year's. When the academic year changes, last year's sections stay theirs for **one month** (late marks, report-card fixes, attendance corrections); after that only ADMIN and PRINCIPAL reach them |

**Deputy class teacher:** `deputyClassTeacherId` on a section (`POST`/`PATCH /academics/sections`, ADMIN and PRINCIPAL; `null` removes it). It must be a teacher other than the class teacher.

Self-service lives under `/api/v1/me` (portal), plus `my-…` endpoints in library, transport and hostel, and `/hr/me/…` for staff (own attendance, leave, payslips).

**Families and earlier years:** `GET /me/students` gives each child's `userId`, `current` enrollment and `years`: every year the child was enrolled in, newest first (`{ academicYearId, yearName, startDate, endDate, isCurrent, archived, sectionId, section, rollNumber, status }`). The child's year-bound pages take one of those years in `X-Academic-Year-Id` (default: the current year): timetable, attendance, report cards (`?academicYearId=` still works), admit cards, homework, behaviour remarks, diary and leave requests. A year the child was not enrolled in is 404, like another family's child. Other years are read-only: while `X-Academic-Year-Id` names a year other than the current one, signing the diary, applying for or cancelling leave, acknowledging a behaviour remark and submitting homework are refused with 409 ("Academic year 2025-26 is read-only here: only the current year can be changed"). Without the header these writes work as before. Certificates list every year's already.

### Module owners and operators

The add-on modules (library, transport, hostel, HR, inventory, helpdesk) each have a built-in **owner** role: `LIBRARIAN`, `TRANSPORT_MANAGER`, `HOSTEL_MANAGER`, `HR_MANAGER`, `INVENTORY_MANAGER`, `HELPDESK_MANAGER`. Beyond the roles, an endpoint also lets in anyone with a live **assignment** that grants its permission (`/administration/access`):

| What | Who sets it up | What it gives |
|---|---|---|
| **Operator role** (`/operator-roles`): a named set of permissions from one module, e.g. "Transport desk: view routes, assign students, print rosters" | ADMIN, or the module's owners | Exactly those permissions, to every holder |
| **Operator assignment** (`POST /assignments { operatorRoleId, userId, validFrom?, validTo? }`) | ADMIN, or the module's owners | One user holds the role between the dates (inclusive). A user may hold several roles in several modules |
| **Owner assignment** (`POST /assignments { kind: "OWNER", module, userId }`) | ADMIN only | A staff account becomes an owner of the module, on top of its own role |
| **Handover** (`POST /handovers { module, fromUserId, toUserId, note? }`) | ADMIN, or the module's owners | Someone else takes over a person's work in the module (below) |

**What an owner can do.** An owner, built-in role or by assignment, is the administrator inside their module: they hold **every permission of the module**, including any the module lists for ADMIN only (for example its [activity log](#activity-logs)), and they manage its operators. A permission the module marks **adminOnly** is the exception: only the roles it lists hold it, never an owner or an operator (today: removing helpdesk categories, `helpdesk.categories.remove`). Two things stay ADMIN's: deciding **who owns** a module (making, changing, ending or handing over an ownership, `administration.access.manageOwners`), and anything outside the module. Self-service permissions follow the account's role, so a staff member who owns transport has no "my transport".

- **Permission catalogue:** `GET /administration/access/permissions?module=&grantable=true` lists every permission key with its module, resource, action and label, grouped, for building role editors.
- **Owner-only permissions** never go into an operator role: managing operators (`<module>.access.manage`), reading the module's activity log (`<module>.activity.read`), and approval-type actions the module marks (stock adjustments, leave decisions, cancelling approved leave, payroll finalization). **Self-service** permissions (`my-…`, `/hr/me/…`, applying for leave) follow the account's role only.
- **Effective access:** `GET /administration/access/users/:userId/access` (ADMIN: every module; an owner: their modules) and `GET /administration/access/me/access` show each permission with where it comes from: `ROLE`, `OPERATOR`, or `OWNER` (an owner assignment, or `{ type: "OWNER", role }` for what a built-in owner role holds beyond its own list).
- **Changes apply on the next request:** revoking (`DELETE /assignments/:id`, the row stays as history with status `REVOKED`) or editing a role takes effect at once. Assignments are listed with a status as of today: `SCHEDULED`, `ACTIVE`, `EXPIRED`, `REVOKED`.

**Handover: a new operator takes over completely.** `POST /administration/access/handovers { module, fromUserId, toUserId, note?, includeOwnership? }` → 201, all in one transaction:
- Each live or upcoming operator assignment of `fromUser` in the module is revoked (`revokeReason: "HANDOVER"`), and `toUser` gets the same operator role from today (an upcoming one keeps its later start) until the original end date. The note defaults to "Handed over from …".
- The module's records with `fromUser` as the **responsible person** go to `toUser`. Today that is the hostel warden (`hostels.wardenUserId`); the other modules have no such field yet.
- **History is never rewritten:** who created, recorded, issued, allocated or approved something stays as it was.
- `includeOwnership: true` (ADMIN only) also hands over `fromUser`'s ownership of the module.
- `fromUser` may already be deactivated. Afterwards they have no access in the module through assignments. If their own role gives some, that is unchanged: change their role or deactivate them.
- The response lists what moved: `assignments` (`endedAssignmentId`, new `assignmentId`, dates) and `records` per kind (`{ kind, label, count, records: [{ id, name }] }`). The message reads "Hostel work of Asha Rao handed over to Ravi Kumar: 1 operator assignment (Hostel desk); Hostels (warden): Boys Hostel (HST-001)".
- **Refused:** the same person on both sides (400); a `toUser` who is not an active employee, or who cannot hold what moves (already the module's built-in owner, an administrator, not eligible as a warden) (422); nothing to hand over (422); `toUser` already holding the same role for overlapping dates (409). Nothing moves when anything is refused.

---

## Activity logs

Every successful write (`POST`, `PUT`, `PATCH`, `DELETE`) is recorded after the response, in the school's own MongoDB. Entries are read-only: there is no endpoint to change or delete one.

| Field | Example |
|---|---|
| `createdAt` | `2026-10-17T09:12:44.120Z` |
| `module` | `library` (the permission's first part; else the `/api/v1/<module>/` path). Operator roles, assignments and handovers are filed under the module they concern, so `/hostel/activity` shows who was given or lost hostel access |
| `permission`, `action` | `library.loans.circulate`, "Issue, return and renew books; collect fines" (the permission's catalogue label) |
| `summary` | "Book issued to Asha Rao. Due 2026-11-02" (the response's message) |
| `userId`, `role`, `actor` | Who did it; `actor: { name, role }` is a snapshot taken at the time, so the log reads the same after a rename or a role change |
| `entityId` | The record acted on (the created or returned record, else the last id in the path) |
| `method`, `path`, `statusCode`, `payload`, `ipAddress` | The request; `payload` is the body with secrets removed and long lists summarised |

**Two views, the same filters** (paginated, newest first):

| Endpoint | Who | Shows |
|---|---|---|
| `GET /administration/audit-logs` | ADMIN | Every module. Filter `?module=` too |
| `GET /<module>/activity` (`/library/activity`, `/finance/activity`, …) | ADMIN, and the module's owners (built-in role or by assignment) | That module only. Everyone else, operators included, gets 403 |

One entry: `GET /administration/audit-logs/:id`, or `GET /<module>/activity/:id` (404 if it belongs to another module). Every module has a tab except `/auth` and `/me`.

Filters: `userId`, `permission` (an exact key, or a prefix ending in a dot: `library.loans.`), `entityId` (a record's history), `method`, `from` and `to` (inclusive days, UTC), and `search` (words in the summary, any casing, matched literally).

Sign-in events (`auth.login`, `auth.login.failed`) are recorded separately under module `auth`. They are in the central log, never in a module's tab.

## AI agent tools

Module features an AI agent can call, as **tools**: a name, a description written for the model, a JSON Schema input and a result shaped for a model to read (short, named, with `next` steps). An agent acts as the person who connected it: the same token, school, role and grants. A tool never does more than that person could do through the API.

| Endpoint | What |
|---|---|
| `GET /agent-tools` | The tools the signed-in user may call (MCP tool shape: `name`, `title`, `description`, `inputSchema`, `annotations`). `?format=anthropic` gives `{ name, description, input_schema }` to pass straight to the Claude Messages API's `tools` |
| `POST /agent-tools/:name` | Runs a tool with the body as its input; `data` is the tool's result. Bad input is 400 with the field named, as elsewhere |
| `POST /mcp` | The same tools as a **Model Context Protocol** server (Streamable HTTP, stateless, JSON responses): `initialize`, `ping`, `tools/list`, `tools/call`. One JSON-RPC 2.0 message per request; no batches, no sessions, no event stream (a `GET` asking for one gets 405). A failing tool is a result with `isError: true` and the reason, so the agent can correct itself |

**Who:** `administration.agentTools.use` (every employee role by default; a school can narrow it with operator roles). Each tool also needs its own permission. The timetable tools need `academics.scheduling.*` (ADMIN, PRINCIPAL), so a teacher's agent doesn't see them.

**Audit:** a tool that writes is recorded like any write, under the tool's permission (`academics.scheduling.generate`…). Read-only tools leave no entry. Generated timetables also record `origin: AGENT_TOOL`.

**Connecting an agent**, for example Claude Code:

```sh
claude mcp add --transport http school https://<host>/api/v1/mcp --header "Authorization: Bearer <access token>"
```

Access tokens are short-lived (see Authentication), so this suits trying it out. Long-lived agent keys are an open item (D-78).

**Tools today** (academics/scheduling):

| Tool | Does | Changes data |
|---|---|---|
| `get_timetable_inputs` | What a class timetable is made from: days, bell schedule, sections' subjects, classes a week and teachers, teacher loads, problems found before solving | No |
| `generate_class_timetable` | Plans the week for the year or some sections; saves a draft | A draft only |
| `generate_exam_timetable` | Gives every paper of an exam a date and sitting; saves a draft | A draft only |
| `list_timetable_drafts`, `get_timetable_draft` | Drafts, and one draft as a section's or teacher's week (one line per day) or as exam sittings | No |
| `apply_timetable_draft` | Writes a draft (annotated destructive: agents are told to ask first) | Yes |
| `discard_timetable_draft` | Sets a draft aside | Yes |

**Adding a module's tools:** `defineTool({ name, title, description, input, permission, readOnly, destructive, handler })` from `src/common/agent-tools/agentTools.js`, in the module's `tools/` folder, listed in `src/agentTools.js`. Reuse the module's services and zod validators. Field `.describe()` texts become the schema descriptions the agent reads.

---

## Modules

| Module | Base path | What it covers |
|---|---|---|
| Users | `/users` | Accounts, staff, teachers, parents, students. Admission in one step (account, profile, parents, enrollment) |
| Academics | `/academics` | Years (with archiving), classes, subjects, sections, teacher assignments, enrollments and promotion, calendar, attendance, timetable, grade scales, exams and papers, marks, report cards, homework, the NEP policy and Holistic Progress Cards |
| Auth | `/auth` | Sign-in, refresh, sign-out, devices, invitations, password reset and change |
| Portal | `/me` | Student, parent and teacher self-service, and the notification inbox |
| Administration | `/administration` | School settings and logo, CSV imports, the central audit log, access (permission catalogue, module owners, operator roles, handovers) |
| Finance | `/finance` | Fee heads, installment plans and per-student assignment, structures, late-fee rules and waivers, concessions, invoices, payments (counter and online, partial), student credit, refunds with administrator approval, receipts and refund receipts, statements, the school's own Razorpay keys, double-entry general ledger |
| Communication | `/communication` | Notifications (in-app, email, SMS, WhatsApp) and announcements to audiences; the school's messaging settings, DLT templates and usage |
| Reports | `/reports` | Dashboards (overview, attendance, fees, academics), exports, and the UDISE+ / APAAR files |
| Files | `/files` | Student, staff and general documents |
| Library | `/library` | Policy and circulation rules, catalogue (ISBN) and public catalogue, copies, loans (back-dated, blocks, lost and found), fines (part-payments, partial waivers, credit), holds, stock-taking, reports, reminders |
| Transport | `/transport` | Vehicles (compliance dates, the route each serves), routes and stops, seat assignments, rosters |
| Hostel | `/hostel` | Hostels, rooms, bed allocations by date range (pre-booking, transfers, extensions, year-end roll-over; cancelling a transfer's booking gives back the old bed unless `restorePrevious: false`), bed availability (`?studentId=` or `?gender=`: only hostels that take them), occupancy, resources (lockers, mess and laundry plans) and their assignments (with their `room`) |
| HR | `/hr` | Staff attendance, leave types, requests (`?sort=`) and balances, salary structures (`isCurrent`, `?current=true`; never in a finalized month, `arrearsFrom` pays arrears for finalized months with the next run, `dryRun` previews them: B13), payroll runs, payslips (`?search=` on a run's list) |
| Inventory | `/inventory` | Categories, vendors, items, stock ledger (weighted average cost), low-stock, valuation and consumption reports |
| Helpdesk | `/helpdesk` | Tickets anyone raises (queries, requests, complaints, grievances, suggestions) in categories with handlers: the raiser's own tickets (`/helpdesk/me`; students and parents at `/me/helpdesk`), the handlers' queue, internal notes, transfers, anonymous grievances, satisfaction ratings, FAQs, reports. An add-on run by `HELPDESK_MANAGER` |

---

## Workflows

### Admission

`POST /users/students` creates the account, profile, parents and enrollment in one transaction. Each parent is either an existing `parentId` or a new `user`/`profile`:

```json
{
  "user": { "firstName": "Asha", "lastName": "Rao", "email": "asha@example.com" },
  "profile": { "admissionDate": "2026-06-01" },
  "parents": [
    { "user": { "firstName": "Meera", "lastName": "Rao", "email": "meera@example.com" }, "relation": "MOTHER", "isPrimaryContact": true },
    { "parentId": "7c1e…", "relation": "FATHER" }
  ],
  "enrollment": { "academicYearId": "…", "sectionId": "…", "admissionType": "NEW" }
}
```

The **admission number** (`ADM26-0001`), the student code (`STU26-1-000001`) and the roll number are generated, and returned with the student (`admissionNumber`, `studentCode`, `enrollment.rollNumber`).
- **Admission number:** by the school's rule (`GET/PATCH /academics/enrollments/policy`, `admissionNumbers`). `YEARLY` (the default): `ADM<yy>-<serial>`, where yy is the start year of the academic year the student is admitted into and the serial counts that year's admissions in the school (4 digits, then 5 after 9999). `CONTINUOUS`: one series across years, `prefix` + serial padded to `width` (`2019/0461`), which is what an import that kept a school's old numbers switches to. A failed admission takes no number. Numbers already held (imported, or from before numbers were generated) are skipped. The admission number never changes: `profile.admissionNumber` is not accepted on admission or on `PATCH /users/students/:id`, and is ignored like any unknown field (a `PATCH` with nothing else is refused with 400, as an empty update). Only an import may keep a student's old number (below).
- **Roll number:** the next number at the end of the section (`1A-008`). Sections are put in order with an [assignment](#roll-numbers).

`GET /users/students?search=` finds students by part of the name (first, middle, last, or first and last), admission number, student code, email, phone, or the roll number they hold now (their `ACTIVE` enrollment). Any case; a teacher still sees only their sections' students.

For many students (any spreadsheet layout, saved as CSV), and for everything else a school moves in from its old system, see [Imports](#imports-moving-a-school-in).

`GET /administration/imports/students/template` downloads a CSV whose headers match the fields exactly. Email is optional, for the student and the parent; a parent is found (or created) by email, else by mobile number (one parent account per number).

### Imports (moving a school in)

Every kind works the same way (AUD-031). `GET /administration/imports/types` lists the kinds the caller may run, with their fields and options:

| Kind (`slug`) | Who | What one row is |
| --- | --- | --- |
| `students` | ADMIN, STAFF | a student with class, section, optional roll number, up to two parents; options `academicYearId`, `keepAdmissionNumbers` |
| `staff` | ADMIN | a teacher or staff member: role (any but ADMIN), employee code (kept, or generated), department, designation, joining date, contact |
| `fee-balances` | ADMIN, ACCOUNTANT | what a student (by admission number) owed when the school moved in; options `academicYearId`, `asOfDate`, `dueDate` |
| `past-payments` | ADMIN, ACCOUNTANT | a payment made before the move (admission number, date, amount, old receipt number, method, description) |
| `library-books` | ADMIN, LIBRARIAN | one physical copy: its old accession number (kept as the copy's barcode), title, authors (`;`), ISBN, publisher, year, category, item type, shelf, price, acquired on, source |
| `inventory-stock` | ADMIN, INVENTORY_MANAGER | a stock item (SKU, name, category, unit, reorder level, location) with its opening quantity and unit cost; option `asOfDate` |

1. `GET /administration/imports/<slug>/template` downloads a CSV whose headers match the fields exactly, with an example row that passes as it is.
2. `POST /administration/imports/<slug>` (multipart `file`, options as form fields or query) → **201**. Nothing is imported yet; the status is `MAPPING`. The response lists the sheet's columns with sample values, the fields with the column each was matched to, any required fields still unmatched, and a check of the first 20 rows (`preview`: `ok`, or a `message`; `skip: true` for a row already in the school).
3. Optionally, `PATCH /administration/imports/:importId { "mapping": { "email": "Pupil Email" } }` corrects the matching (`null` unmaps a field; a field the kind does not have is 422).
4. Optionally, `POST /administration/imports/:importId/dry-run` → 200: every row checked against the school's records and the rows above it, as starting would, and nothing written. `dryRun: { checkedAt, totalRows, wouldCreate, wouldSkip, failed, rowErrors }` stays on the import until the mapping changes.
5. `POST /administration/imports/:importId/start` → **202**: the import runs in the background. `GET /administration/imports/:importId` shows progress (`succeeded`, `skipped`, `failed`), per-row errors (without the rows' personal data) and a `summary`. `DELETE` cancels before the start, or deletes a finished import.

Running the same file again adds nothing: a row already in the school is **skipped** (a student or employee with the same email and name; for students who keep their numbers, the number too). A different person with an email or number already used is a row error.

- **Students:** a parent is found by email (an existing parent account), else by phone (an existing parent whose number ends with the same 10 digits; spaces, dashes and +91 do not matter), else created (a new parent needs an email or a phone, names and the relation; every parent needs the relation). Email is optional for students too (AUD-013): a student without one is found again on a re-run only by a kept admission number with the same name. `rollNumber` empty: the next free number of the section. With `keepAdmissionNumbers=true` the `admissionNumber` column becomes a field: each number is kept (letters, digits, `/ . _ -`, in capitals), refused when another student holds it or another row has it, and a row without one takes the next number of the series. Before the first row, the school's rule becomes `CONTINUOUS` after the highest kept number (the most common prefix among numbers ending in digits, padded like its shortest; the series never moves backwards); `summary.admissionNumbers` says where it stands. Send `continueSeries=false` to keep the numbers but leave the rule alone. As on the admission form (AUD-136), a row names a parent (an email or a phone) or fills `noGuardianReason` with why there is none; it goes on the student's record. `middleName`, `category` and `religion` are optional; the last two take a code or label of their lists (`OBC`, `Hindu`: AUD-143).
- **Library books:** copies of one title share a catalogue entry, matched by ISBN, else by title and first author (in the catalogue or earlier in the file). Each copy gets the library's own accession number (`ACC-000001`…) and keeps the old one as its barcode, so the old label scans at the desk. A copy whose old number is already a barcode in the library is skipped. `summary.library: { books, copies }`.
- **Inventory opening stock:** a new SKU adds the item (its category by name, created when missing) and, for a quantity above 0, one `RECEIPT` movement on `asOfDate` at the unit cost (`reason` "Opening stock", `reference` `OPENING-STOCK`), so the stock ledger starts from the counted balance and the average cost from the rate. An SKU already in the inventory is skipped. Units accept common spellings (Nos, ltr, kgs). `summary.openingStock: { items, value, asOfDate }`.
- **Opening fee balances:** each row becomes one `OPENING_BALANCE` invoice in the year (never an archived one) with one "Previous dues" line (`lineType: OPENING_BALANCE`), issued on `asOfDate` and due on the row's `dueDate` (else the option, else `asOfDate`). It is posted Dr receivables / Cr 3000 opening balance equity on `asOfDate`, so no fee income is counted twice; families see and pay it like any invoice, and it is overdue and in the defaulter lists once past due. One per student and year: the same amount again is skipped, a different one is a row error (cancel the first invoice to bring another).
- **Past payments:** kept for reference only (`pastPayments` on the student's statement, latest first), never posted and never changed; the same student, date, amount and receipt number is skipped.
- **Teachers and staff:** accounts are created **without invitations**. `POST /administration/imports/:importId/invitations` → 200 `{ invited, skipped }` sends the set-password invitations to the accounts the finished import created (`accountsCreated`), when the school chooses; accounts that already set a password are skipped. `summary.accountsByRole` counts what was created.

### Roll numbers

Roll numbers keep their format (`<class><section>-<serial>`: `1A-001`, `LKGA-012`). The **order** follows the school's rule.

1. **The rule:** `GET /academics/enrollments/policy` (every employee) → `{ rollNumberOrder, ageToleranceYears, admissionNumbers: { series, prefix, width, next }, updatedAt }`. `PATCH … { admissionNumbers: { series?, prefix?, width?, next? } }` sets the admission-number rule (`next`: the number the next admission gets in a `CONTINUOUS` series). `PATCH /academics/enrollments/policy { rollNumberOrder }` (ADMIN, PRINCIPAL) → 200; it applies to the next assignment and promotion, never to numbers already given.

   | `rollNumberOrder` | Order |
   |---|---|
   | `ALPHABETICAL` (default) | First name, then middle name, then last name, ignoring case and accents (`aarav` = `Aarav`, `Émile` = `emile`); namesakes by admission number |
   | `RESULT_RANK` | The student's **published final result of the previous academic year** (the latest year starting before the selected one), best percentage first. The final result is the current published version of the year's assessment scheme (annual result) with a report card for the student, else of a `FINAL` exam (the most recently published first). Withdrawn or superseded versions, incomplete results and report cards failing their seal do not count. Students without a result (new admissions, gaps) follow the ranked ones, alphabetically. Ties alphabetically |

2. **Assign:** `POST /academics/enrollments/roll-number-assignments` (ADMIN, PRINCIPAL; the year from `X-Academic-Year-Id`, default the current year) with exactly one of `{ "sectionId" }`, `{ "classId" }` or `{ "all": true }` → **200**. Each section is renumbered 1..n in one transaction: students in the section (`ACTIVE`) first, by the rule; rows of students who left (`LEFT`) keep their relative order after them, since a section's numbers are unique across both. One assignment runs at a time per school, and new enrollments into those sections wait for it.

   ```json
   {
     "rule": "RESULT_RANK",
     "academicYear": { "id": "…", "yearName": "2027-28" },
     "previousAcademicYear": { "id": "…", "yearName": "2026-27" },
     "dryRun": false,
     "totals": { "sections": 1, "students": 9, "changed": 3 },
     "sections": [
       { "sectionId": "…", "sectionName": "Class 12-A", "classId": "…", "students": 9, "changed": 3,
         "ranked": 6, "unranked": 3, "left": 0, "nextRollNumber": "12A-010" }
     ]
   }
   ```

   `previousAcademicYear`, `ranked` and `unranked` appear under `RESULT_RANK` only. `changed` counts students whose number changed.
   - **Preview:** add `"dryRun": true` (as in the hostel roll-over). The same answer, nothing saved, and each section lists `order`: `[{ enrollmentId, studentId, name, admissionNumber, currentRollNumber, rollNumber, previousResult }]` (`previousResult: { percentage, result, source }` or null, under `RESULT_RANK`), for a confirmation dialog.
   - **Refused:** not exactly one of the three (400); a section or class with no sections in the year (422); an archived year (409, previews too); other roles (403).
3. **Later enrollments** (late admissions, transfers, single promotions) take the next number at the end of the section. Nobody is renumbered unless an assignment is run again. A number typed in by hand that is ahead of the series is skipped.
   - **A number already used:** `POST /academics/enrollments { rollNumber }` and `PATCH /academics/enrollments/:id` (a new `rollNumber`, or a `sectionId` the current number is carried into) are refused with 409 `CONFLICT` when a row of that section already holds the number (students who left and removed rows keep theirs): `"Roll number 1A-005 is already used in Class 1-A, by Asha Rao"`, with `details: [{ field: "rollNumber", message }]` for the form.
4. **Bulk promotion** (`POST /academics/enrollments/promotions/bulk`) enrols the section's students in the order of the rule for the target year, so a new year's empty section is numbered by the rule (under `RESULT_RANK`, by the year being left, if its final result is published by then). A section that already has students keeps their numbers, and the newcomers follow in rule order.
5. **What refers to roll numbers:** nothing stores them except the enrollment. Attendance, marks, homework, report cards, transport rosters and exports refer to the enrollment's student and section and show the current number. A **published report card keeps the roll number it was published with** (snapshots are frozen); the next published version shows the new one.

### Setting up a year

1. `POST /academics/academic-years` creates the year (`isCurrent: true` makes it current).
2. Create classes, subjects and sections (`…/bulk`).
3. Add section subjects and teacher assignments.
4. Set periods and the timetable (`/academics/timetable/…`). Clashes of section, teacher or room are rejected. Set each section subject's `weeklyNoOfClasses`, then the timetable can be generated (see Generating timetables).
5. Add the calendar: holidays and events. These decide working days for attendance and leave.

### Generating timetables

Class and exam timetables can be generated (`/academics/scheduling`, ADMIN and PRINCIPAL). Generating only makes a **draft run**; nothing changes until it is applied.

1. **Check:** `GET /academics/scheduling/class-timetable/inputs` (header year) lists the days, the bell schedule, each section's subjects with their classes a week and teacher, every teacher's weekly load, and problems: a subject with no teacher or no classes a week, a section or teacher with more classes than periods.
2. **Generate:** `POST /academics/scheduling/class-timetable/runs`. Every field is optional:
   - `sectionIds`: default every section.
   - `mode`: `FILL` (default) keeps the lessons already there and places what is missing; `REPLACE` plans the week again.
   - `subjects[]`: `doublePeriods`, `maxPerDay`, `preferredPeriods`, `avoidPeriods`, a shared `room` (a lab), narrowed with `classIds`/`sectionIds`.
   - `teachers[]`: `unavailable` days or periods, `maxPerDay`, `maxConsecutive`.
   - `closedPeriods[]`: a half-day Saturday, an assembly.
   - `pinned[]`: classes that must be at a time.
   - `teacherMaxPerDay`, `teacherMaxConsecutive`, `weights`, `seed`, `attempts`, `timeLimitMs`.

   Hard rules are never broken: one class at a time for a section, a teacher and a room; availability and daily limits; doubles in two periods in a row with no break between. The draft's `report` gives `score` (placed of required periods, `complete`), `issues` (with messages), `unplaced` classes with the reason in most periods, and `changes` (what applying adds, removes and keeps).
3. **Look:** `GET /academics/scheduling/runs/:runId/sections/:sectionId` and `…/teachers/:teacherId` return the timetable's usual week grid, each lesson marked `NEW`, `KEPT`, `PINNED` or `OTHER`. `GET /academics/scheduling/runs` lists drafts (without their timetables).
4. **Apply:** `POST /academics/scheduling/runs/:runId/apply` writes it in one transaction. In REPLACE mode, the planned sections' lessons are removed first. It applies once (409 after). It is refused with 409, naming what changed, if the bell schedule, sections, subjects, teacher assignments or timetable changed since the draft was made. An incomplete draft needs `allowIncomplete: true`; the rest is added by hand. Or `POST …/discard`.

The same seed and request give the same timetable; another seed gives an alternative.

**Solving runs off the API's event loop** (AUD-007): the request waits for its draft (still `201` with the run), but the solve itself runs in a worker thread, so every other request keeps being answered. The solver stops at `timeLimitMs` with the best timetable found; one still running `TIMETABLE_SOLVER_GRACE_MS` later is stopped (`503`). If the client disconnects, its solve is cancelled. A school generates one timetable at a time: a second generation while one runs gets `409`. When `TIMETABLE_SOLVER_THREADS` solves are running and `TIMETABLE_SOLVER_QUEUE` more are waiting, a new one is refused at once with `503` ("try again in a minute") instead of waiting.

**Exams:** `POST /academics/scheduling/exam-timetable/runs` with `examId`. Options:
- `startDate`/`endDate`: default the exam's dates.
- `sessions`: one to three sittings a day; default 09:30–12:30.
- `maxPapersPerDay` (1), `minGapDays` (0).
- `align`: `CLASS` (default: a subject at the same time for every section of a class), `SCHOOL` or `NONE`.
- `spread`: `EVEN` or `COMPACT`.
- `durations`, `restDayBefore`, `avoidDates`, `keepScheduled`.

Only school days are used (holidays, vacations, weekly off days and off Saturdays are skipped), and other exams' papers are avoided. A window too short is reported per section. Applying needs a complete draft and writes every paper's date and time through the exam's calendar event (created if it has none).

### Attendance

1. **Choose how attendance is taken:** `PATCH /academics/attendance/policy` (ADMIN) with the school's `mode`. **The mode is the same for every class**; `classModes` is refused with 400. The change can be made on any day, but it starts on `modeEffectiveFrom`, **tomorrow or later** in the school's time zone (the default is tomorrow). Today or an earlier date is refused with 422, so registers already taken never change meaning. A change replaces or cancels the ones scheduled from that date on; choosing the mode already in force then only cancels them. `GET …/policy` shows today's `mode` and the changes `scheduled`.

   | Mode | Registers per day | A day counts as |
   |---|---|---|
   | `DAILY` | one (`kind: DAY`) | its mark |
   | `TWO_SESSIONS` | `FORENOON` and `AFTERNOON` | each session is half a day; present in one = 0.5 day |
   | `PERIOD_WISE` | one per timetabled period (`kind: PERIOD`, `periodNumber`) | present when the share of periods attended reaches `periodPresenceThreshold` (default 50%) |

   The school can switch modes over the year. Every day is read in the mode the school had that day: summaries list the `modes` of their range (`[{ mode, from, to }]`), and the dashboard, exports and missing registers go day by day.

2. **Take a register:** `POST /academics/attendance` with `sectionId`, `date`, `kind` (and `periodNumber` for periods) and the marks. A register that does not fit the school's mode that day is refused with a message saying which one to take.
   - **Daily and half-day registers:** the class teacher or the deputy class teacher (ADMIN and PRINCIPAL: any).
   - **Period registers:** the teacher timetabled in the slot, **any teacher of the section** (a teacher assigned a subject in it, its class teacher or deputy), or ADMIN and PRINCIPAL. Anyone else gets 403: "Only a teacher of Class 6-A can take its Period 2 register; otherwise mark the period free". The period must be a period of the bell schedule that is not a break, and not a free period (409: remove the free period first). The subject is the timetable's for that slot unless `subjectId` is sent (a teacher who taught their own subject); with nothing timetabled, `subjectId` is required. A subject sent must be taught in the section or its class.
   - The register records who took it (`takenBy`, with `takenByName`). A period taken by a teacher other than the slot's timetabled teacher is marked `substitute: true` (ADMIN and PRINCIPAL never are; with nothing timetabled, nobody is replaced).
   - **Remove a mark:** `DELETE /academics/attendance/register/students/:studentId?sectionId&date[&kind&periodNumber&overrideReason]` takes one student's mark out of a register (the student is unmarked again). The same people as for taking the register, under the same lock (after the edit window: override roles, with `overrideReason`); archived years are read-only. The register goes with its last mark, so it is no longer taken (`registerRemoved: true`).
3. **Cover a period (period-wise days only):**
   - `GET /academics/attendance/cover` lists **my sections** (a teacher's sections; every section for ADMIN and PRINCIPAL) when the school takes attendance by period today, with today's `mode`. On other days the list is empty: daily and half-day registers have no substitutes, the class teacher, the deputy, or ADMIN/PRINCIPAL takes them.
   - `GET /academics/attendance/cover/:sectionId` (a section of mine) lists that section's periods today, each with the timetabled subject and teacher, whether its register is taken, and `free` (with its reason) for a free period, plus the subjects taught in the section.
   - `GET /academics/attendance/register?sectionId&date=<today>&kind=PERIOD&periodNumber=` opens the student list.
   - `POST /academics/attendance { …, kind: "PERIOD", periodNumber, subjectId? }` records it. `subjectId` is needed only if the teacher taught something other than the timetabled subject.
   - The screen: **section → period** (the subject is filled in from the timetable and can be changed) **→ student list**. A teacher's own classes come from `GET /me/teaching/timetable`, so they can open them in one tap.
4. **Free periods:** when a period's teacher is away and no teacher of the section covers it, the period is marked free (a leisure period) instead of taking its register.
   - `POST /academics/attendance/free-periods { sectionId, date, periodNumber, reason, overrideReason? }` → 201, or 200 when it was already free (the reason is updated). By the section's class teacher or deputy, ADMIN or PRINCIPAL.
   - Only on period-wise school days, up to today; the period must be in the bell schedule and not a break; a period whose register was taken cannot be freed (409). The edit-window lock applies as to registers: after it, only the override roles, with an `overrideReason`. Archived years are read-only.
   - `GET /academics/attendance/free-periods?sectionId&from&to&page&limit` lists them (staff; a teacher sees their sections'). `DELETE …/free-periods/:freePeriodId[?overrideReason=]` removes one, so the register can be taken.
   - A free period has no register: it is **never a missing register** and counts in nobody's attendance (periods held are registers taken). The day's register view and the cover screen show it with its reason.
5. **See the day:** `GET /academics/attendance/register?sectionId&date` returns every register of the day with each student's marks (`FN`, `AN`, `P1`…), who took each, whether a substitute did, free periods (`free: { id, reason, markedBy, markedByName, markedAt }`; a lock override also has `byName`), and the resulting day status. `taken` is true when every register due (free periods excepted) was taken. A teacher outside the section gets 403; the one exception is a teacher timetabled in the section without teaching a subject there, who can open the register of their own period (`&periodNumber=`).
6. **Percentages:** summaries return the day percentage, and the period percentage when the whole range is period-wise, with a per-day breakdown. In period-wise ranges, `GET …/summary`, `GET …/students/:id` and the portal (`/me/students/:id/attendance`) also give **each subject**: `subjects: [{ subjectId, name, held, attended, excused, percentage, daysAttended }]`, where `daysAttended` counts the days with at least one attended period of that subject. The overall period percentage and the threshold-based day status stay as secondary figures. A range across a switch of mode is counted in days (`basis: DAYS`). Parents get one absence alert per missed session, or one per day on period-wise days.
7. **Registers nobody took:** an untaken register doesn't lower the students' percentages (D-30), but someone answers for it. `GET /academics/attendance/missing-registers?from&to[&sectionId&teacherId]` (up to 92 days, up to today) lists every expected register not taken: sections with students, working days only, the school's mode that day, and on period-wise days only timetabled periods that are not free. Each row has the date, section, kind and period, subject, the person who answers for it (`responsible`) and why (`responsibleAs`, `reason`); `locked` and `editableUntil` say whether taking it now needs an override; `byTeacher` counts them per teacher. `freePeriods` lists, apart, the expected periods that were marked free (same fields, plus `free`).

   | Register | Who answers for it |
   |---|---|
   | `DAY`, `FORENOON`, `AFTERNOON` | the class teacher |
   | `PERIOD` | the teacher timetabled in the slot; if their account is inactive, the teacher assigned that subject in the section |

   ADMIN and PRINCIPAL see every section; a teacher sees only the registers they answer for. Every evening each teacher gets one in-app notice (`ATTENDANCE_MISSED`) listing that day's registers they did not take. Closed days send nothing.

8. **Substitution planning (ADMIN plans; PRINCIPAL reads):** on a date, every lesson whose timetabled teacher is away needs cover. Away means staff attendance marks the teacher `ABSENT`, `LEAVE` or `HALF_DAY`; approved leave writes these marks ahead of time. A `HALF_DAY` misses the periods before its check-in or after its check-out, or every period when neither is recorded. Plans use the academic year the date falls in.
   - `GET /academics/substitutions?date=` (default today) returns `absentTeachers: [{ teacher, status, checkIn, checkOut, remarks, onLeave, periods }]`. Each period is `{ timetableSlotId, period, section, subject, room, absentTeacher, ended, status, plan }`, where `status` is one of `NEEDED`, `SUBSTITUTE`, `ACTIVITY`, `LEISURE` or `NOT_NEEDED`. The response also has `counts`, `editable` (today and later working days), and `noLongerNeeded`: plans whose teacher is no longer away. A closed day, or a date in no academic year, has `workingDay: false` and its `closure`. An unplanned period is `NEEDED` until it ends, then `LEISURE`.
   - `GET …/summary` serves the home page: `{ date, needed, periods, absentTeachers, next: { date, needed, … } }` for today and the next working day.
   - `GET …/candidates?date&timetableSlotId` lists every teacher, best first, with `available` / `unavailableReason` (away, teaching then, already covering then), `teachesSection`, `teachesSubject`, and the day's `lessonsThatDay` and `coversThatDay`. It also gives the section's `subjects`.
   - `PUT /academics/substitutions { date, timetableSlotId, kind, substituteTeacherId?, subjectId?, activity?, note? }` → 201, or 200 when it replaces the lesson's plan (one per lesson and date).
     - `SUBSTITUTE` needs `substituteTeacherId`, and `subjectId` when they teach another subject of the section.
     - `ACTIVITY` needs `activity`; `substituteTeacherId` (the teacher in charge) is optional.
     - `LEISURE` takes neither.
     - `NOT_NEEDED` (the teacher takes it) is only for a `HALF_DAY`.
     - Refused with 409 for a teacher who is away, teaching or already covering then. Refused with 422 for a lesson whose teacher isn't away, a past date or a closed day.
   - `DELETE …/:substitutionId` cancels a plan: the lesson needs cover again.
   - `GET …/mine?from&to` (teachers; default the next 7 days) lists the lessons I cover.
   - **Effects:**
     - The planned substitute (or an activity's teacher in charge) can open and take that period's register, which defaults to their planned subject.
     - The cover screen lists the sections they cover today (`covering: true`) and each period's `planned` cover.
     - Missing registers make the substitute answer for a covered period (`responsibleAs: SUBSTITUTE`). A leisure period, with its teacher away and no substitute or teacher in charge, goes under `freePeriods` with `free.leisure: true` and is never missing.
     - The substitute gets an in-app `SUBSTITUTION` notice when assigned or taken off.
     - Only plans still needed count for attendance: once the teacher is back (or the lesson moved), the old substitute no longer takes the register, the cover screen drops it, and the register takes the lesson's subject.
     - Removing a lesson from the timetable (by hand, or applying a `REPLACE` draft) cancels its plans for today and later dates, with the same notice as a cancel; past days' plans stay. The response says how many: `substitutionsCancelled`.

9. **Student leave (parents apply; the class teacher decides):** a parent asks for a child's leave in the portal, the class teacher or deputy of the child's section (or the principal or an admin) approves or rejects it.
   - **Applying:** `POST /me/students/:studentId/leave-requests { fromDate, toDate?, session?, reasonCategory, reason }` (PARENT) → 201 `PENDING`. `toDate` defaults to `fromDate`. `session` is `FULL_DAY` (default), `FORENOON` or `AFTERNOON`; a half day is for one date. `reasonCategory` is `ILLNESS`, `MEDICAL`, `FAMILY`, `TRAVEL`, `RELIGIOUS`, `EVENT` or `OTHER`. `days` counts the school days in the range (weekly offs and holidays left out), or 0.5 for a half day, and is fixed then.
   - **Refused:** dates outside an academic year, or crossing its end (422); a range with no school day (422); more than 60 days in one request (422); past days beyond the attendance edit window (`editWindowDays`, 422); a student who is not active in that year (422); overlapping a pending or approved request of the child (409; two different halves of one date don't overlap). Another family's child is 404.
   - **The family's list:** `GET /me/students/:id/leave-requests` (`?status&from&to`; the header's year; newest days first; STUDENT and PARENT), each with `canCancel`. `POST …/:requestId/cancellation { reason? }` (PARENT) withdraws a pending request, or an approved one before its first day. An approved leave that has started is 422; a rejected or cancelled one, 409.
   - **Staff:** `GET /academics/student-leaves` (`?status&sectionId&studentId&from&to`; the header's year). A teacher sees the sections they teach. Each row has `canDecide`, and `meta.pending` counts the pending requests the caller decides. `GET …/:requestId`. `POST …/:requestId/decision { decision: APPROVED | REJECTED, note? }`: `note` is required to reject. Only the class teacher or deputy of the student's section decides among teachers (others 403). A request already decided is 409.
   - **Effects of approval:** the student's `ABSENT` marks on the leave's school days become `EXCUSED` (remark "On approved leave"), in every register for a full day and in that session's register for a half day. Locked registers are included. The response gives `excusedMarks`. `GET /academics/student-leaves/on-leave?sectionId&date` lists the section's students with a pending or approved leave that day, so the register can show them. Absence alerts are not sent for students on approved leave covering the register.
   - **Notices (in-app):** a new request goes to the section's class teacher and deputy (or the principal and admins when the section has neither). A decision goes to the student and parents. A withdrawn approved leave goes to the class teacher.

10. **Low attendance (below 75% by default; D-85):** a student is *low* when their attendance for the year so far is under the policy's `lowAttendanceThreshold` (default 75), once they have at least `lowAttendanceMinDays` counted days (default 10). Only the days the student was marked count, as in the summary's `percentage` (D-30). In a period-wise year it is the period percentage, which already counts only periods taken. ADMIN sets both with `PATCH /academics/attendance/policy` (1–100 and 1–365).
   - **Teachers:** `GET /academics/attendance/low-attendance[?sectionId]` (ADMIN, PRINCIPAL, TEACHER) → `{ academicYearId, asOf, threshold, minDays, total, sections: [{ section: { id, name }, role, students }] }`. A teacher gets the current year's sections they lead or teach; `role` is `CLASS_TEACHER`, `DEPUTY` or `SUBJECT` (null for ADMIN and PRINCIPAL, who get every section). Only sections with a low student are listed, the teacher's own class first. Each student is `{ studentId, rollNumber, firstName, lastName, percentage, basis, attendedDays, countedDays, toRecover }`, lowest first. `toRecover: { unit: DAYS | PERIODS, count }` is how many full days (or periods) in a row bring them back to the threshold.
   - **Families:** `GET /me/attendance-alerts` (STUDENT, PARENT) → `{ asOf, threshold, minDays, students: [{ studentId, firstName, lastName, section, percentage, basis, attendedDays, countedDays, toRecover }] }`. It lists the caller's children (or the student) who are low; the list is empty when none are.
   - **Alerts:** every evening (14:30 UTC) each school is checked. A student who has *fallen* below since the last run gets one `ATTENDANCE_LOW` notice to their parents (in-app and SMS). Each class teacher and deputy gets one in-app list of their own students who fell. There is nothing more while the student stays low. Once back at or above the threshold, a later fall alerts again (state: Mongo `LowAttendanceFlag` per student and year).

### Exams and results

1. **Rules:** `POST /academics/result-policies` defines how marks become results (marks only, letter grades, GPA, pass/fail; pass criteria, compartment, grace, best-of-N, absences, ranking, rounding). `POST /academics/result-policy-assignments` applies one to an exam in one class, an exam, or a class; `isDefault` makes it the school default. The most specific wins: exam + class, exam, class, school default, then the built-in standard rules. `GET /academics/result-policies/resolution` says which applies and why. Grade scales can start from a template (`GET /academics/grade-scales/templates`).
2. `POST /academics/exams` creates the exam, then `POST /academics/exams/:examId/papers` adds papers (date, time, room, max and pass marks). Their dates and times can be generated (see Generating timetables). Split a subject with `component` (THEORY, PRACTICAL…); use `gradingType: GRADE` for subjects graded without marks. On PATCH, `null` clears an exam's type, dates and grade scale, and a paper's date, times and room. A grade scale that an exam or a result policy uses cannot be removed (409).
3. `POST /academics/marks` or `/marks/bulk` records marks, a grade alone for GRADE papers, or an absence with `absenceReason` (ABSENT, MEDICAL, EXEMPT). Teachers can do this only for their sections. The bulk save is all or nothing: every entry is checked, and a refusal lists each refused entry (`details[].field`: `marks.<index>`). `GET /academics/marks` reads one student's marks, one paper's (`examPaperId`) or one section's (`sectionId`), optionally for one exam. `DELETE /academics/marks/:marksId` clears an entry (who may record it).
4. `POST /academics/report-cards/previews` runs any policy (saved or inline) on the real marks and shows what would change. Nothing is saved.
5. `POST /academics/exams/:examId/result-publication` publishes results as version 1 and freezes a report snapshot per student. Students and parents are notified once, and see the snapshot in `/me/students/:id/report-cards` (also as PDF, rendered from the snapshot).
6. After a correction, `GET …/result-publication/comparison` shows live results against the published version, and `POST …/result-publication/versions` publishes the next version. `DELETE …/result-publication` withdraws it from the portal; every version stays available to staff (`GET …/result-publication/versions`, `GET /academics/report-cards/snapshots`).
7. Term and annual results: `POST /academics/assessment-schemes` combines exams with weights that add up to 100. It has the same results, preview and publication endpoints, with CGPA across the exams.
8. Teachers' own assessments: give a scheme `buckets` (`[{ name: "Teacher assessments", weight: 20 }]`; exam and bucket weights add up to 100; send a bucket's `id` to keep it). Teachers list the year's buckets (`GET /academics/assessments/buckets`), add items (`POST /academics/assessments`: TEST, ASSIGNMENT, PROJECT, OTHER, with `maxMarks` and `counts`) and record marks (`POST /academics/assessments/:id/marks`: MARKED with marks, ABSENT = 0%, EXEMPT or MEDICAL = left out, `clear: true` removes an entry). Homework joins a bucket with `bucketId` on create or update (null takes it out); its graded submissions are its marks. Per subject, a student's items are averaged and fill the bucket's weight. In scheme results a bucket is one more entry of `scheme.exams` and of each subject's `exams` (`examId: "bucket:<id>"`, `kind: "BUCKET"`). See D-77.


### NEP 2020: Holistic Progress Card, UDISE+ and APAAR

Everything here is **off until the school opts in** (D-82). While a feature is off, its endpoints answer 409 ("The school has not opted for …"), after the usual 404s for unknown records.

1. **The NEP policy:** `GET /academics/nep-policy` (every employee) → `{ holisticProgressCard, hpcStages, udiseExport, apaarExport, udiseCode, stages, updatedAt }`. `PATCH /academics/nep-policy` (ADMIN, PRINCIPAL) with any of those fields → 200.
   - `hpcStages`: some of `FOUNDATIONAL` (Nursery to UKG, Class 1–2), `PREPARATORY` (Class 3–5), `MIDDLE` (Class 6–8), `SECONDARY` (Class 9–12); default the first three. A class's stage comes from its grade level, so a class without a level has none.
   - `udiseCode`: the school's 11 digits. Required before `udiseExport` can be switched on (422), and can't be cleared (`null`) while that export is on.
2. **Holistic Progress Card** (one card per student per exam, recorded by the class teacher beside the marks; teachers are limited to the sections they are class teacher of, as for report cards):
   - `GET /academics/holistic-progress/exams/:examId/sections/:sectionId` → the stage (`levels` with the stage's labels: Stream / Mountain / Sky for Foundational, Beginner / Proficient / Advanced otherwise), `abilities` (awareness, sensitivity, creativity), `reflections`, the subjects the section sits in the exam, and per student `assessedSubjects`, `reflections`, `complete`, `updatedAt`, plus a `summary`.
   - `GET /academics/holistic-progress/exams/:examId/students/:studentId` → the card: school (with the UDISE code), student (date of birth, gender, mother tongue, PEN, APAAR id, roll number, section), stage, `subjects: [{ subject, entry }]`, the five reflections, the exam's `academic` result (what families are shown: no marks under pass/fail policies) and `attendance` from the start of the year to the end of the exam.
     - `academic.resultSource`: `PUBLISHED` once the exam's results are published: the student's published report card (the current version, the same one families see), so marks edited later don't change it; `publishedVersion`, `publishedAt` and `integrity` (`VERIFIED`, or `TAMPERED` when the card fails its seal: then no result is given) come with it. `PROVISIONAL` before publishing, or for a student the publication has no card for: the live result, and the PDF says it is provisional.
   - `PUT` the same path (ADMIN, PRINCIPAL, TEACHER) **replaces** the card: `{ subjects: [{ subjectId, awareness, sensitivity, creativity, selfAssessment, peerAssessment, remark }], interests, strengths, areasToImprove, teacherRemark, parentFeedback }`. Levels are `BEGINNER`, `PROFICIENT`, `ADVANCED` or null; what is left out is cleared. A subject the section doesn't sit in the exam is 422; a subject listed twice is 400; an archived year is 409.
   - `GET …/students/:studentId/pdf` prints it (Part A about the student, Part B subjects × abilities with self and peer assessment, Part C feedback, then the result).
   - 409 when the school has not opted in, or the class's stage is not in `hpcStages`.
3. **Students' national ids** are on the student profile (`PATCH /users/students/:id`): `pen` (11 digits), `apaarId` (12 digits), `apaarConsentOn` (date) and `motherTongue`. `pen`, `apaarId` and `apaarConsentOn` accept `null` to clear them. PEN and APAAR id are unique in a school (409).
4. **UDISE+ and APAAR files** (ADMIN, PRINCIPAL, STAFF; the year from `X-Academic-Year-Id`; students currently enrolled; `sectionId` for one section):
   - `GET /reports/government-exports/readiness?sectionId=` → `students`, `ready.udise` / `ready.apaar`, `apaar.generated` / `consentGiven` / `consentPending`, missing counts per field and the first 100 students with gaps. Works whether or not the exports are on.
   - `GET /reports/government-exports/udise?format=xlsx|csv&sectionId=&examId=|schemeId=` → the UDISE+ student profile in the layout of the Data Capture Format 2025-26, Part B: the header block (academic year, UDISE code, grade PP3/PP2/PP1/1–12, section, roll number, PEN), then the fields 4.1.1–4.1.20, 4.2.1–4.2.6 and 4.5.1–4.5.2, each header with its DCF number. Coded fields carry the DCF codes (gender, social category, minority group from the religion, mother tongue language code, previous-year status). Dates are DD/MM/YYYY and the name is in capitals. Fields the system doesn't hold (Aadhaar, BPL, CWSN …) are blank columns. A last "To check before upload" column lists missing and uncoded values. With `examId` (same year), 4.5 is filled: the exam's result code (Pass 1, Fail 3), the percentage and the days attended so far.
     - Once the exam is published, 4.5.1 is each student's published report card (the current version families see), not live marks. Before that it is the live result, and the check column says "Result provisional" (also for a student the publication has no card for). A published card that fails its seal leaves the result blank, with a note. The XLSX title says "published, version N" or "provisional: not published".
     - `schemeId` (instead of `examId`, same year) takes an assessment scheme's weighted result, e.g. the annual result, from its published report cards. It is 409 until the scheme is published. Sending both is 400.
   - `GET /reports/government-exports/apaar?format=xlsx|csv&sectionId=&pending=true` → the APAAR portal's mandatory fields in its order: PEN, name, date of birth, gender, mobile, mother's and father's names, then name as per Aadhaar and Aadhaar number (blank, as Aadhaar isn't stored). After those come consent, consent date, APAAR ID, status and what is missing; PEN counts as required. `pending=true` lists only students without an APAAR id.
   - The files carry the school's data under the portals' field names. The portals' own upload templates are filled from them (see D-82).

### Fees

1. **Set up:**
   - fee heads;
   - installment plans for the year (`POST /finance/installment-plans`: "Annual", "Quarterly", "Monthly"…, shares adding up to 100%);
   - late-fee rules (`POST /finance/late-fee-rules`: grace days, slabs by delay, optional cap, one school default);
   - `POST /finance/fee-structures` (annual items, the plans it offers and its default plan, its late-fee rule);
   - concessions (percent, or a fixed amount per year; category; fee heads) and concession grants.
2. **Choose plans:** `POST /finance/plan-assignments { studentId, installmentPlanId }`, or `/plan-assignments/bulk` for a section, a class or a list. Students without one pay by each structure's default. While nothing of the year is paid, a change cancels and re-issues the unpaid invoices; after that it is refused (409).
3. **Bill:** `POST /finance/invoices/generation { feeStructureId, sectionId? | studentIds?, throughDate?, issueDate?, notes?, background? }` issues every student's installments due by `throughDate` (default: the whole year) under their own plan. Idempotent. Each line shows gross, concessions (by name) and net. Granting or revoking a concession recalculates invoices with nothing paid.
   - **Up to 200 students** (and no `background: true`): issued in the request, in one transaction → `201` with `{ runId, created, skipped, throughDate, byPlan, invoices }`.
   - **More students, or `background: true`** (AUD-021): queued → `202` with the run (`status: QUEUED`, `studentsTotal`) and a `Location` header. A background job issues 200 students per transaction and records progress after each batch. If it stops (an error, a restart), it resumes after its last finished batch. After three failed attempts the run is `FAILED`, with the reason in `error`. Generating again is always safe, because installments already invoiced are skipped.
   - **Follow a run:** `GET /finance/invoices/generation-runs/:runId` returns `status` (`QUEUED`, `RUNNING`, `COMPLETED`, `FAILED`), `studentsDone` of `studentsTotal`, `progress` (%), `created`, `skipped`, `byPlan` and `error`. `GET /finance/invoices/generation-runs?feeStructureId=&status=` lists runs, newest first. Every generation leaves a run, including small ones issued at once.
   - A fee structure has one open run at a time: generating while it is `QUEUED` or `RUNNING` gets `409`.
   - **Transport and hostel billing** (AUD-032): a fee structure with `kind: "TRANSPORT"` or `"HOSTEL"` has no items, only a `feeHeadId` and the plans it offers (monthly, termly…). Generation bills each student with a transport assignment (or a hostel allocation) in the year: each installment covers the months from its due date's month until the next installment (the first from the year's start, the last to its end), at the monthly fee of the student's stop (or the stop's fee slab, `GET/POST/PATCH/DELETE /transport/fee-slabs`; a stop sends `feeSlabId`, and routes show each stop's `effectiveMonthlyFee`) or hostel room. A month used in part is charged by `PATCH /finance/settings { prorataRule }`: `FULL_MONTH` (default), `HALF_MONTH` (half for 15 days or fewer), `DAILY` or `NO_CHARGE`; a stop change within a month is weighted by days. Periods not used issue nothing. Percentage concessions that cover the head apply; fixed ones do not. When an assignment starts, ends or changes, or a bed is allocated, vacated, transferred or cancelled, the student's unpaid invoices of the year are re-priced (one for a period no longer used is cancelled); invoices with money on them stay. `GET /finance/fee-structures?kind=`. A year has at most one `TRANSPORT` and one `HOSTEL` structure (a second would bill everyone twice: 409), and a student's transport assignments never share a day: a new one must start after the last day of an ended one (409), and a seat changed on its own start date is removed, not billed. Assignment reads and `GET /transport/my-transport` show the stop's billed fee (`stop.effectiveMonthlyFee` and `stop.feeSlab`; for families `stop.monthlyFee` and `stop.feeSlabName`).
   - **Arrears carried forward** (AUD-032, year end): `POST /finance/invoices/carry-forward { fromAcademicYearId, toAcademicYearId?, dueDate, issueDate?, studentIds?, dryRun? }` (ADMIN, ACCOUNTANT; `Idempotency-Key` honoured). Each student's open invoices of the old year (any kind, part-paid ones for their balance) become one `ARREARS` invoice in the new year, one `PREVIOUS_DUES` line per old invoice (`carriedFromInvoiceId`); the old invoices turn `CARRIED_FORWARD` (`carriedForwardToInvoiceId`) and take no more payments. The books record the move with one entry (Dr and Cr the same student's receivable) and no new income. `dryRun: true` lists what would move. The old year may be archived; the new one may not. Cancelling the arrears invoice (nothing paid on it) reopens the old ones; a carried invoice cannot be cancelled itself. Statements give `totals.carriedForward` apart from `balance`; the fee dashboards report `broughtForward` (arrears and opening balances, kept out of `billed`) and `carriedForward`, and the collection rate counts both.
   - **Ad hoc charges** (AUD-032): `POST /finance/invoices { studentIds, dueDate, lines: [{ feeHeadId, amount, description? }], academicYearId?, issueDate?, notes? }` (ADMIN, ACCOUNTANT; `Idempotency-Key` honoured) issues one `AD_HOC` invoice per student: an admission fee for new students, a uniform, an exam re-sit, a fine. Posted to each head's income like generated invoices; never in an archived year. Invoices carry `kind` (`STRUCTURE`, `AD_HOC`, `OPENING_BALANCE`, `ARREARS`; `GET /finance/invoices?kind=`) and each line a `lineType` (`FEE`, `OPENING_BALANCE`, `PREVIOUS_DUES`). Only `STRUCTURE` invoices have a structure, plan and installment, take late fees and are recalculated when concessions or plans change. Opening balances come in through the [`fee-balances` import](#imports-moving-a-school-in); the statement (`GET /finance/students/:id/statement`, and the family's `GET /me/students/:id/fees`) also lists `pastPayments` brought in from the old system.
4. **Late fees:** a daily job applies each structure's rule by days overdue. `POST /finance/invoices/:id/late-fee-waiver { reason }` waives it for one invoice; `DELETE` reinstates it.
5. **Collect at the counter:** `POST /finance/invoices/:id/payments` records the payment, then `GET /finance/payments/:id/receipt` gives the receipt PDF (lines, concessions, late fee, amount kept as credit).
6. **Collect online (parent):** the school first saves its own Razorpay keys (ADMIN, `PUT /finance/payment-settings`); without them online endpoints return 422. The family's fee statement (`GET /me/students/:id/fees`) and invoice carry `onlinePayments` (true once the keys are saved), so the app offers Pay only then and otherwise points to the fee counter. Families get the family view of the records (AR-CQF-1): amounts, dates, statuses, receipt numbers and method, with a plain `statusNote` where a status needs one (a failed refund: the school will contact you); staff notes, reasons, staff identities and gateway ids are left out.
   - `POST /me/students/:id/invoices/:invoiceId/payment-orders { amount? }` returns the gateway order (any amount up to the balance, at least 100.00 unless the balance is smaller).
   - The app opens the gateway checkout.
   - `POST /me/payments/confirmations` sends the signed result.
   - Razorpay also calls `POST /public/payments/razorpay/:tenantId/webhook` (the URL is shown in the payment settings).
   - Both paths are idempotent, so a payment is recorded once. Money beyond the balance (two payments in flight) becomes student credit, applied later with `POST /finance/invoices/:id/credit-application` or refunded with `POST /finance/students/:id/credit-refunds`.
7. **Refunds (maker-checker):**
   - `POST /finance/payments/:id/refunds` (ADMIN, ACCOUNTANT) → 201.
     - **An administrator's refund needs no approval:** it is executed at once, recorded as approved by them.
     - **An accountant's refund is a request** (`REQUESTED`, no number yet). No money moves until an administrator approves it, and every administrator is notified in-app.
   - **Approval limit:** `PATCH /finance/settings { refundApprovalLimit }` (ADMIN). An accountant's refund up to this amount is approved at once (`autoApproved: true`). The limit counts what it already let through on the same payment, or the same student's credit, so a refund cannot be split to avoid approval. `0` (the default) means every accountant's refund needs an administrator.
   - **Paying credit back:** `POST /finance/students/:id/credit-refunds { amount?, method, reason, reference? }` follows the same procedure: request, approval, number, receipt and ledger entry. Credit the family leaves with the school stays for later fees. `GET /finance/refunds?creditOnly=true` lists them.
   - **Numbers** (`RFND26-000001`) are given when a refund is executed, so rejected requests leave no gaps.
   - Requests waiting on a payment are set aside: together they never exceed what the payment can still refund. `GET /finance/refunds?status=REQUESTED` lists them.
   - `POST /finance/refunds/:id/approval` (ADMIN) → 200 executes it, under the payment's row lock: what can be refunded is checked again, the gateway is called (online payments), the invoice and credit change, and the ledger is posted. If the gateway refuses, nothing changes and the request keeps waiting. `POST /finance/refunds/:id/rejection { reason }` (ADMIN) → 200. The requester is notified either way.
   - Refunds made in the Razorpay dashboard arrive by webhook and are recorded without approval (they already happened).
   - **Settlements:** Razorpay's payouts into the school's bank are imported every day, and on demand with `POST /finance/settlements/imports { from?, to? }` (ADMIN, ACCOUNTANT). Each is posted once: Dr bank (what arrived), Dr 5800 gateway charges (fees, tax included) / Cr gateway clearing. `GET /finance/settlements` lists them. Do not also enter payouts by hand.
   - `GET /finance/refunds/:id/receipt` (staff) and `GET /me/refunds/:id/receipt` (the family) give the refund receipt PDF for PROCESSED refunds, and for PENDING ones marked as pending at the gateway.
8. **General ledger (double entry):** every invoice, late-fee change, cancellation, payment, credit movement and refund posts a balanced journal entry in the same transaction (`/finance/ledger`). Entries are immutable; corrections are reversals.
   - Chart of accounts: `GET/POST /finance/ledger/accounts` (system accounts are created on first use; schools add their own). `GET /finance/ledger/accounts/:id/ledger?from=&to=` gives the lines with a running balance.
   - `GET /finance/ledger/journal-entries` (filters: dates, `sourceType`, `sourceId`, `accountId`, `studentId`), `GET …/:id`; manual adjustments `POST /finance/ledger/journal-entries` (balanced, not on receivables or student credit) and `POST …/:id/reversal`.
   - Reports: `GET /finance/ledger/trial-balance?asOf=`, `GET /finance/ledger/income-summary?from=&to=`. ADMIN and ACCOUNTANT; PRINCIPAL reads.
9. **Who did it, and what is in use:**
   - Next to each user id comes the person's name: `receivedByName` (payments), `grantedByName` (concession grants), `assignedByName` (plan assignments), `updatedByName` (finance settings), `configuredByName` (payment settings) and `lateFeeWaiver.waivedByName` (invoices).
   - `GET /finance/payments?invoiceId=&receivedBy=` lists one invoice's payments, or those one user received.
   - `inUse: true` means a record is already used. Fee structures and installment plans: invoices were issued from them, so their items or installments are frozen. Ledger accounts: they have journal lines, so they can't be removed. Fee heads: a fee structure, concession or invoice names them. Deleting a fee head in use is refused with 409 `CONFLICT`, and the message says what uses it.
   - Concessions carry `grantCount` (live grants in every year). A journal entry that was reversed carries `reversedBy { id, entryNumber }`; otherwise it is `null`.
   - The fee statement (`GET /finance/students/:id/statement`, `GET /me/students/:id/fees`) and the family's invoice (`GET /me/students/:id/invoices/:invoiceId`) carry the school's `currency`.

### Year end

1. `POST /academics/enrollments/promotions/bulk` promotes a section, with per-student overrides (`REPEAT`, `LEAVE`). The new sections are numbered by the school's [roll-number rule](#roll-numbers).
2. `PATCH /academics/academic-years/:id { "isCurrent": true }` switches the current year to the new one.
3. After the old year has ended and nobody is still active in it: `POST /academics/academic-years/:id/archival`. Its academic records become read-only; fees stay payable.

### Homework

1. A teacher creates `POST /academics/homework` and adds attachments with `POST …/attachments` (multipart).
2. Students and parents see it at `/me/students/:id/homework`.
3. The student submits with `POST /me/homework/:id/submission` (multipart: text and/or file). The student can resubmit until the work is graded.
4. The teacher reviews `GET /academics/homework/:id/submissions` (each submission with its `attachments`, opened with `GET …/submissions/:sid/attachments/:fileId/download-url`) and grades or returns each one with `POST …/submissions/:sid/grading`. `maxMarks: null` on PATCH makes the homework feedback only, unless it counts toward a bucket or a submission has marks.

### Certificates

Bonafide, character and transfer certificates (`/academics/certificates`), printed from the school's own formats (`/academics/certificate-formats`).

1. **Formats:** each type has one format, HTML + CSS stored in the database. Every save is a new version (`POST /academics/certificate-formats/:type/versions`, with `baseVersion` to refuse overwriting someone else's save: 409). The highest version is used for new certificates; `…/versions/:version/restore` saves an old one again as the next version. A school starts on version 1 of the standard formats.
2. **Placeholders:** `{{student.name}}`, `{{class.classSection}}`, `{{certificate.serialNumber}}` and so on (the list per type: `GET /academics/certificates/types`), HTML-escaped; `{{#if path}}…{{else}}…{{/if}}` shows a part only when the value is present (not empty, false or an empty list). A format using an unknown placeholder is refused (422).
3. **Issuing:** `GET …/draft?type=&studentId=` gives the inputs' starting values (a TC's working days and days present from attendance); `POST …/preview` renders it; `POST /academics/certificates` issues it with a serial number per type and year (`BC/2026-27/0001`, `CC/…`, `TC/…`). The student's details and the inputs are frozen with the format version, so `GET …/:id/pdf` always reprints the same certificate. A TC with `markLeft: true` marks the student's enrollment LEFT (transport and hostel release their seat and bed). One TC can be in force per student.
4. **PDF:** printed by a headless Chrome/Chromium (`PDF_BROWSER_PATH`, else a usual install path; 503 when none). Pages render with JavaScript off and no network: images and fonts must be data: URLs, or `{{school.logo}}`.
5. **Families:** the student and their parents see the student's certificates in force at `GET /me/students/:id/certificates` (`?type=`; every year's, newest first; cancelled ones are left out), with `…/:certificateId/document` (HTML for the screen) and `…/:certificateId/pdf` (the same PDF the office prints). The list leaves out who issued it and what was entered. Another student's certificate, or a cancelled one, is 404.
6. **Report card format:** the report card's PDF is printed the same way, from the school's `REPORT_CARD` format in the same store (`/academics/certificate-formats/report-card`, Formats tab › Report card). Its placeholders come with `GET …/report-card` (`placeholders`). Subjects, their parts, a weighted card's exams and co-scholastic areas are lists, repeated with `{{#each report.subjects}}…{{else}}…{{/each}}` (inside, `{{name}}` is the item's field and `{{school.name}}` still works). The `report.show*` flags follow the result policy, so the columns match what families may see. A live card prints with the version in use; a published card prints with the version that was in use when it was published. Preview with `studentId` uses the student's latest exam this year (422 when there are no results).

### Behaviour log book

Each student's behaviour entries for the year (`/academics/behaviour-remarks`, in the `X-Academic-Year-Id` year), read by families at `/me/students/:id/behaviour-remarks`. Choices: D-81, D-88.

1. **Categories:** each school's own list, `GET /academics/behaviour-categories` (active ones, in order; `?includeInactive=true` adds deactivated ones, each with `inUse`, the entries using it). A new school gets the ten starting categories on first use. ADMIN and PRINCIPAL add (`POST { label, description?, polarity, defaultPoints, sortOrder? }`), change (`PATCH /:categoryId`; `active: false` deactivates, `true` brings it back), reorder (`PUT /order { categoryIds }`) and remove (`DELETE`, only while no entry uses it: 409 otherwise). Labels are unique per school, ignoring case. `polarity`: `POSITIVE` suits appreciation (and notes), `NEGATIVE` concerns and incidents (and notes), `NEUTRAL` any entry; a category that doesn't suit the kind is refused (422).
2. **An entry:** `POST /academics/behaviour-remarks { studentId, occurredOn, kind, severity?, categoryId, points?, staffOnly?, remark, actionTaken? }`. `severity` (`LOW`, `MODERATE`, `HIGH`, `CRITICAL`) is required for `CONCERN` and `INCIDENT` and refused on `APPRECIATION` and `NOTE`. `points`: appreciation 0..50, concern and incident −50..0, a note 0; when left out, the category's `defaultPoints` earned or lost. A changed kind or category resets the points to that default unless `points` is sent. `HIGH` and `CRITICAL` entries (or one raised to them) also notify the principal(s) and the section's class teacher in-app, not the author.
3. **Staff only:** `staffOnly: true` hides the entry from the student and the parents: no notice, no acknowledgement (not counted in `unacknowledged`), and it is left out of every portal list, summary and trend. Turning it off notifies the family then.
4. **Staff notes:** `POST /academics/behaviour-remarks/:id/notes { body }`, `DELETE …/notes/:noteId` (the writer, PRINCIPAL or ADMIN). Never returned by the portal. `GET /academics/behaviour-remarks/:id` returns the entry with `followUps[]` and `notes[]`.
5. **Follow-ups:** `POST /academics/behaviour-remarks/:id/follow-ups { actionType, note?, assignedTo?, dueDate?, sharedWithFamily? }` (anyone who may read the entry; assigned to the caller by default; `assignedTo` must be an employee account, who is notified in-app). `GET /academics/behaviour-follow-ups?mine=true&status=&overdue=true&studentId=&remarkId=` lists them open first, then by due date (`overdue`, `canChange` per row). `PATCH /academics/behaviour-follow-ups/:id` changes details or `status`: `DONE` and `CANCELLED` record `completedAt` / `completedBy` (with `outcome`), `OPEN` reopens. The creator, the assignee, the entry's author, PRINCIPAL or ADMIN may change one. Families see shared ones on the entry as `{ id, actionType, dueDate, status, completedAt }` only; a staff-only entry's follow-ups can't be shared (422). Removing an entry removes its follow-ups and notes.
6. **Summary and trends:** `GET …/students/:studentId/summary` adds `points { net, earned, lost }`. `GET /academics/behaviour-remarks/trends?classId=&sectionId=&studentId=&from=&to=` (at most one of the three; the range is kept inside the year, default the whole year): `totals`, `monthly[] { month, counts, earned, lost, net }`, `byCategory[]`, `bySeverity`, and `studentsToWatch { from, to, days, students[] { recent, previous, change } }` (concerns and incidents in the last 30 days against the 30 before, rising first; not for one student). `GET …/leaderboard?sectionId=` or `?classId=`: the section's (or class's) students by net points, `rank` shared on equal points. Teachers count only what they may read, and see leaderboards of the sections they teach (403 otherwise). Families: `GET /me/students/:id/behaviour-remarks/trends` (no staff-only entries, no students to watch).

### Helpdesk

Tickets anyone signed in raises (common HR case-management tools): `QUERY`, `REQUEST`, `COMPLAINT`, `GRIEVANCE` or `SUGGESTION`, in a category whose handlers work it, plus a knowledge base of FAQs. Not tied to the academic year. An add-on module: its owner role `HELPDESK_MANAGER` (and ADMIN) holds every `helpdesk.*` permission except removing categories (ADMIN only; creating is the manager's too, owner decision 2026-12-05). PRINCIPAL is not a manager by role: they can be a category's handler, or be given the module through `/administration/access`. There is **no SLA** (D-89): no due times, no overdue flag or view. Choices: D-89.

1. **Categories:** `GET /helpdesk/categories` (every category, disabled ones too, in order, each with `handlers[]`; employees). A school starts with eleven (Fees & payments, Transport, … Other); a new school gets them on first use. `HELPDESK_MANAGER` and ADMIN add (`POST { name, description?, raiserGroups, allowAnonymous?, isEnabled?, handlerIds? }`, `helpdesk.categories.create`); only ADMIN removes (`DELETE`, `helpdesk.categories.remove`, only while it has no ticket: 409 otherwise); `HELPDESK_MANAGER` and ADMIN change (`PATCH /:categoryId`; `handlerIds` replaces the handlers; `isEnabled: false` stops new tickets) and reorder (`PUT /order { categoryIds }`). `raiserGroups`: `PARENT`, `STUDENT`, `TEACHER`, `STAFF` (every other employee role). Handlers are active employees (`GET /helpdesk/categories/handler-options`). Names are unique per school, ignoring case.
2. **Raising:** employees at `/helpdesk/me`, students and parents at `/me/helpdesk` (same routes below each). `GET …/categories` lists the enabled categories the caller's group may use (no handlers). `POST …/tickets { categoryId, type, priority?, subject, description, studentId?, isAnonymous? }` → 201 with the ticket (`ticketNumber` `HD-0001`, one running number per school). `studentId`: a parent's own child (404 otherwise); a student's ticket is always about themselves; employees pick from `GET /helpdesk/me/students?q=&limit=` (students enrolled this year: a teacher's are those of the sections they teach, 422 for others; every other employee, any). `isAnonymous` only where the category allows it, and never with a student (422). An anonymous raise answers with `reporterToken` once: the ticket stores no raiser (AUD-141), so the raiser sends it back in the `X-Helpdesk-Follow-Up` header (comma-separated with their other tokens, up to 100; malformed ones are ignored) on every `…/tickets` request to list it and work it; without it the ticket is 404. An anonymous ticket raised before follow-up tokens gets its `reporterToken` in the list row (a new one on each visit until one comes back in the header, which then removes the stored link). Files: `POST …/tickets/:ticketId/attachments` (multipart `file`, one per upload, optional form field `messageId` for one of the caller's replies; up to 10 on the ticket, 5 per reply); `GET …/attachments/:fileId/download-url`.
3. **The raiser's side:** `GET …/tickets` (`?status=&type=&categoryId=&q=`, newest first), `GET …/tickets/:ticketId` → the ticket with `messages[]` (public replies only), `timeline[]` (public events only), `attachments[]`, and what they may do: `canReply`, `canWithdraw`, `canReopen` / `reopenUntil`, `canRate`. `POST …/replies { body }` (an `ON_HOLD` ticket goes back to `IN_PROGRESS`), `POST …/reopening { reason }` (a `RESOLVED` ticket, within 7 days of the resolution: `REOPENED`), `POST …/rating { rating: 1-5, comment? }` (once, after it is resolved or closed; reopening clears it), `POST …/withdrawal { reason? }` (while it is still open: `CANCELLED`). Another person's ticket is 404.
4. **FAQs:** readers use `GET …/faqs?q=&categoryId=&limit=` (the published FAQs whose `audience` includes the caller's group, in the school's order; `categoryId`: that category's and the general ones; `q`: any of its words of 3+ letters, best matches first: the raise form asks with the subject being typed) → `[{ id, question, answer, categoryId, category, updatedAt, myVote }]`, and `PUT …/faqs/:faqId/vote { helpful }` ("Was this helpful?", one answer per person; a new one replaces it). `answer` is plain text (blank lines between paragraphs). `HELPDESK_MANAGER` and ADMIN write them at `/helpdesk/faqs` (`GET ?q=&categoryId=&status=PUBLISHED|DRAFT`, paginated, each with `votes { helpful, notHelpful }` and `updater`; `POST { question, answer, categoryId?, audience, isPublished?, sortOrder? }`; `GET`/`PATCH`/`DELETE /:faqId`). Drafts are never shown to readers. Questions are unique per school, ignoring case. A school starts with eight published FAQs (fees, receipts, sign-in, bus, leave, payslips, anonymity, what happens after raising).
5. **The queue:** `GET /helpdesk/tickets?view=MINE|UNASSIGNED|OPEN|CLOSED|ALL&status=&type=&priority=&categoryId=&q=` (employees; handlers see their categories' tickets and any ticket assigned to them, `HELPDESK_MANAGER` and ADMIN every ticket). `meta.counts { mine, unassigned, open }` and `meta.scope { manager, categoryIds }`. Each ticket carries `nextStatuses` and `isFinished`. `q` searches the number, subject and description, never the raiser. `GET /helpdesk/tickets/:ticketId` adds `messages[]` (with internal notes), the whole `timeline[]`, `attachments[]`, `handlers[]` (the category's handlers) and `assignable[]` (who the caller may assign, each with `handler: true|false`: the handlers; for `HELPDESK_MANAGER` and ADMIN also every other employee, themselves included).
6. **Working a ticket:** `PATCH /:ticketId { priority?, type? }`; `PUT /:ticketId/assignment { assigneeId }` (a handler of the ticket's category, the caller's own id for "assign to me", or `null`; a helpdesk manager or admin may also choose any employee, so a category without handlers can still be worked; 422 for anyone else); `POST /:ticketId/transfer { categoryId, note? }` (the assignee stays only if they handle the new category; the note becomes an internal note); `PUT /:ticketId/status { status, note }`: `IN_PROGRESS`, `ON_HOLD` (note required: what is needed from the raiser), `RESOLVED` (note required: the resolution) or `CLOSED` (note required unless it was resolved). Moves follow `nextStatuses`; others are 409. The note is shown to the raiser. `POST /:ticketId/replies { body, internal? }`: a public reply (the first one moves an `OPEN`/`REOPENED` ticket to `IN_PROGRESS`) or an internal note (`internal: true`, never shown to the raiser). Handlers attach files to their own replies (`messageId` required).
7. **Anonymous tickets:** in every staff response, `raisedBy`, `raiser` and `raiserGroup` are null, and the raiser's replies, events and files carry no author (`authorId`, `author`, `actorId`, `actor` null; files never say who uploaded them). Notices to handlers say "raised anonymously". The raiser's own writes on an anonymous ticket are not written to the audit trail, and its raiser gets no notices (a notice would link them to it).
8. **Closing by itself:** a resolved ticket the raiser did not reopen within 7 days is closed by an hourly job (`AUTO_CLOSED` in the timeline).
9. **Notices (in-app, type `HELPDESK`, `data { ticketId, ticketNumber, raisedByMe? }`):** a new ticket → the category's handlers (none: the helpdesk managers and admins); an assignment by someone else → the assignee; a handler's public reply or status change → the raiser; the raiser's reply, reopening or withdrawal → the assignee, or the handlers; a transfer → the new category's handlers.
10. **Reports:** `GET /helpdesk/reports/summary?from=&to=` (`HELPDESK_MANAGER`, ADMIN; default the last 12 months, at most 24): `open` now (by status, unassigned), and for tickets raised in the range `volume`, `satisfaction { average, ratings, distribution }`, `byCategory[]`, `byType[]`, `byPriority[]`, `monthly[] { month, raised, resolved }`. The module's activity log: `GET /helpdesk/activity`.

### Messaging: SMS, WhatsApp and email

How messages leave the platform (AUD-033); the owner's setup (DLT, providers, webhooks, limits) is in OPERATIONS.md, "SMS and WhatsApp".

1. **Templates only.** An SMS or WhatsApp message is always one of the fixed templates (`GET /communication/messaging/templates`: `key`, `channel`, `label`, `usedFor`, `body` to register — `{#var#}` for DLT, `{{1}}` for WhatsApp —, `variables`, `source` `SCHOOL`|`PLATFORM`, `registered`). Alerts carry their own template (absence, low attendance, fee reminder, payment received); a staff message or an announcement sent by SMS/WhatsApp carries "New message" / "New notice" with its title, pointing to the app. A template that is not registered for the sender in use is refused: the staff request with 422 and the reason, an alert's delivery `SKIPPED` with the reason.
2. **The school's sender** (ADMIN; PRINCIPAL reads): `GET`/`PATCH /communication/messaging/settings { sms: { ownSender, senderId, entityId, schoolName }, whatsapp: { ownNumber, phoneNumberId, accessToken }, email: { fromName, replyTo }, routes }`. The access token is write-only (`accessTokenSet`). `PUT /communication/messaging/templates/:channel/:templateKey` (SMS `{ dltTemplateId, providerTemplateId? }`, WhatsApp `{ whatsappName, whatsappLanguage? }`) registers a template for the school's own sender; `DELETE` clears it.
3. **Fallback order:** `routes: { ATTENDANCE_ABSENT: ["WHATSAPP", "SMS", "EMAIL"], … }` (types `ATTENDANCE_ABSENT`, `ATTENDANCE_LOW`, `FEE_REMINDER`, `PAYMENT_RECEIVED`, `ANNOUNCEMENT`, `MESSAGE`; `[]` removes one). An alert then goes by the first channel; the next is tried when one is skipped (no consent, no opt-in, no number, not registered, limit), refused, or reported failed. For messages and announcements the order only orders the channels the sender picked.
4. **WhatsApp** needs the family's opt-in: the consent `MESSAGES_WHATSAPP` given for the child (or, for a message not about one child, for any of the parent's children). A withdrawn `MESSAGES_SMS` / `MESSAGES_EMAIL` / `MESSAGES_WHATSAPP` stops that channel for messages about the child.
5. **Delivery statuses** (per channel of a notification, and counted in announcement delivery reports): `PENDING`, `QUEUED` (the provider took it), `SENT`, `DELIVERED`, `FAILED` (the provider's reports, through the verified webhooks under `/public/messaging`), `SKIPPED` (with the reason), `STANDBY` (waiting in a fallback order), `NOT_NEEDED` (an earlier channel got through).
6. **Usage and limits:** `GET /communication/messaging/usage?months=6` → `{ currentMonth, limits: { EMAIL, SMS, WHATSAPP }, months: [{ month, channels }] }`. Limits are set by the platform owner; past one, nothing more goes on that channel that month (`SKIPPED`), and the administrators get one in-app notice (type `MESSAGING_LIMIT`). Sign-in codes are counted but never stopped.

### Library

1. **Set up:** `PATCH /library/policy`:
   - Blocks are on by default (`blockOnFines`, `blockOnOverdue`). The fine limit `fineBlockThreshold` is **each school's own amount**; until it is set, fines do not block, and `GET /library/policy` lists it in `setupNeeded`.
   - Exceptional closed days outside the school calendar (the break between two academic years, a renovation week) are entered by hand: `POST /library/closures { fromDate, toDate, reason }`, listed with `GET`, removed with `DELETE /library/closures/:id`. Fines skip them on either fine-day basis, and due dates move past them.
   - Other settings: overdue block, `fineDayBasis`: `ACADEMIC_DAYS` counts only working days of an academic year or `CALENDAR_DAYS` every day, lost-copy charges and the lost-and-found window, hold pickup days, `maxHoldsPerBorrower` (each school's own limit; 5 to start), reminders, parent notices). `POST /library/circulation-rules` sets loan days, loan limit, renewals, fine per day, grace days and maximum fine for a borrower role (students optionally by class) and an item type (`BOOK`, `PERIODICAL`, `MEDIA`; `REFERENCE` is never lent). The most specific rule applies, and its terms are copied onto each loan.
2. **Catalogue:** `POST /library/books`, then `POST /library/books/:id/copies { count, price, acquiredOn, source, itemType? }` (returns the array of new copies, with their accession numbers). On `PATCH /library/books/:id`, `null` clears `isbn`, `subjectId`, `publishedYear` and `category` (`""` also clears `category`). Everyone searches `GET /library/catalogue` (availability and due dates, no prices or staff notes).
3. **Issue:** `POST /library/loans { accessionNumber, borrowerUserId }`. The desk finds borrowers with `GET /library/borrowers?search=&role=` (active students and employees; every word must match the name, admission number or class; sorted by name). The due date is moved to the next open day of the school calendar. `issuedOn` (with `backdateReason`) records a past loan. A borrower with overdue items or fines above the threshold is refused (422) unless `overrideReason` is sent.
4. **Fines:** they accrue daily, capped at the copy's price or the rule's maximum. `POST /library/loans/:id/fine-payment` takes any part of what has accrued, also while the book is out; `POST …/fine-waiver { amount?, reason }` waives part or all. The return settles the fine against what was paid.
5. **Lost and damaged:** `POST /library/loans/:id/return { condition: "LOST" }` charges max(price + processing fee, minimum charge); `{ condition: "DAMAGED", damageCharge }` charges for damage. `POST /library/loans/:id/recovery` puts a found copy back; within the policy's window the replacement charge is reversed and what was paid towards it becomes library credit (`method: "LIBRARY_CREDIT"` spends it).
6. **Holds:** `POST /library/my-holds { bookId }` (a parent adds `borrowerUserId`) or `POST /library/holds` at the desk. A returned copy is kept (`ON_HOLD`) for the first reader in the queue, who is notified; uncollected holds expire nightly and the copy moves on. Renewals are refused while others wait.
7. **Stock-taking:** `POST /library/stock-checks`, `POST …/scans { codes }`, `GET …/missing`, `GET …/unexpected`, then `POST …/closure` marks unscanned copies `MISSING`.
8. **Reports:** `GET /library/reports/current-loans | overdue | fines-collected | fines-outstanding | most-borrowed | inactive-borrowers | acquisitions`, as JSON or `?format=csv|xlsx`.
9. **Self-service:** `GET /library/my-loans` (loans and history), `/library/my-holds`, `/library/my-fines` (outstanding, credit, payments, blocks). Each takes `borrowerUserId` to show one person (a parent: one child); anyone the caller may not see is 404. `POST /library/my-loans/:loanId/renewal` renews on the desk's rules (renewal limit, not overdue, nobody waiting), and is also refused while the borrower is blocked (other overdue items, fines above the limit); the desk can still renew then. These self-service answers are the borrower's view (AR-CQF-1): no return notes, back-dating or override reasons, and no ids of the staff who issued, took back, received or waived.
