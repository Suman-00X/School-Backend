# Who reads what about people

The permission catalogue in code is the source of truth (`GET /api/v1/administration/access/permissions`, and `docs/ENDPOINTS.md` lists each route's permission and roles). This page explains the **need-to-know rules for children's, parents' and employees' personal data**: which role sees which fields and documents by default, and why. A school can change the defaults per role (see "Role policies" below).

Legend: **Y** = by default; **own** = only students of the sections the teacher teaches (class teacher, deputy or subject teacher; other students answer 404); **-** = refused (403) or the fields are left out of the response.

## Students (`/users/students`)

| Data | Permission | ADMIN | PRINCIPAL | STAFF (office) | ACCOUNTANT | TEACHER | TRANSPORT / HOSTEL | LIBRARIAN / INVENTORY / HELPDESK / HR |
|---|---|---|---|---|---|---|---|---|
| Directory: name, student code, admission number and date (lists, pickers, search by name or number) | `users.students.read` | Y | Y | Y | Y | own | Y | Y |
| The student's email and phone (and searching by them) | `users.students.readContact` | Y | Y | Y | Y | own | Y | - |
| Sensitive: blood group, category, religion, PEN, APAAR id and consent date, mother tongue, notes | `users.students.readSensitive` | Y | Y | Y | - | - | - | - |
| Parents and guardians of a student: names, relation, contact | `users.students.readParents` | Y | Y | Y | Y | own | Y | - |
| Attendance registers and a child's attendance history | `academics.attendance.read` | Y | Y | Y | - | own | - | - |
| Class and section (enrolments) | `academics.enrollments.read` | Y | Y | Y | Y | Y | Y | Y |

Why:
- **Directory for every employee:** every back-office module names students (library issue desk, transport and hostel assignment, inventory issue, helpdesk tickets about a student). A name, code and class is what those screens need.
- **Contact for those who deal with the family:** the office and management; fees (the accountant chases dues); a child's own teachers; transport (pick-up and drop contacts) and the hostel (guardians of boarders). The library, stores, helpdesk and HR do not phone families about a child.
- **Sensitive details for the office and management only:** category, religion and the national ids are needed for admissions, government returns (UDISE+, APAAR), certificates and scholarships, which the office prepares. Teachers do not need them to teach; a school that wants class teachers to see blood groups adds `users.students.readSensitive` to TEACHER in its role policy (the teacher scope still applies).
- **Sensitive fields are never in a list:** `GET /users/students` and `GET /users/parents` never return them, whoever asks; they come with one record (`GET /users/students/:id`, `GET /users/parents/:id`), and each such read is recorded in the audit trail (who read whose record, not the values).
- **Fields are left out, not blanked:** a key the caller may not read is absent from the JSON.

## Parents (`/users/parents`)

| Data | Permission | ADMIN | PRINCIPAL | STAFF | ACCOUNTANT | TEACHER | TRANSPORT / HOSTEL | Other managers |
|---|---|---|---|---|---|---|---|---|
| Parent directory: name, parent code, email, phone | `users.parents.read` | Y | Y | Y | Y | - | - | - |
| Occupation, annual income, notes (one record at a time, audited) | `users.parents.readSensitive` | Y | Y | Y | - | - | - | - |

Teachers, transport and the hostel reach a child's guardians through the student (`/users/students/:id/parents`), which never carries occupation or income.

## Documents (`/files`)

| Kind | Permission | ADMIN | PRINCIPAL | STAFF | HR_MANAGER | Every other staff role |
|---|---|---|---|---|---|---|
| General school documents | `files.documents.read` | Y | Y | Y | Y | Y |
| Student documents and photos (birth certificates, ID copies, medical papers) | `files.documents.readStudent` | Y | Y | Y | - | - |
| Staff documents (appointment letters, ID proofs) | `files.documents.readStaff` | Y | - | - | Y | - |

- A kind the caller may not read is invisible: lists leave it out (asking for it by `ownerType` lists nothing), and opening, downloading or deleting such a file answers 404.
- Uploading stays with the office (`files.documents.upload`: ADMIN, STAFF); deleting needs `files.documents.remove` and the right to read that kind.
- Download links live **5 minutes** (they need no token) and every link handed out is recorded in the audit trail: who, which file, whose record, until when (never the link).
- Teachers do not read the file store; homework and helpdesk attachments go through their own modules' rules.

## Exports

| Export | Permission | Default roles | Extra rule |
|---|---|---|---|
| Student register (`/reports/exports/students`) | `reports.exports.students` | ADMIN, PRINCIPAL, STAFF | gender and date of birth only with `users.students.readSensitive`; student contact with `readContact`; parent contact with `readParents` |
| UDISE+ / APAAR files and readiness (`/reports/government-exports/*`) | `reports.governmentExports.read` | ADMIN, PRINCIPAL, STAFF | also needs `users.students.readSensitive` (every column is sensitive) |
| Every generated download (CSV / Excel exports, report cards, payslips, receipts, certificates, admit cards) | its own | - | recorded in the audit trail: who, which file, the request's filters and the row count; never the content |

## Official documents

Certificates (bonafide, character, transfer) and the Holistic Progress Card print the fields the government format needs (category, religion, PEN, APAAR). They are produced by the roles that hold those modules' own permissions (certificates: the office and management; the card: management and the class teacher), whatever `readSensitive` says: issuing the document is the purpose.

## Role policies (per school)

A school's administrator can change the built-in employee roles for their school: **Administration › Access › Role policies** (`GET/PUT /api/v1/administration/access/role-policies/:role`, permissions `administration.access.readPolicies` / `managePolicies`, ADMIN only).

- **Roles:** PRINCIPAL, ACCOUNTANT, STAFF, TEACHER and the six module managers. ADMIN cannot be changed (it always holds everything); students and parents have no policy.
- **Take away:** any permission the role holds by default, except self-service ones, those every role holds (sign-in, own profile) and those of the add-on module the role owns (the librarian runs the library whole).
- **Add (allowlist):** a permission of a core module that another non-administrator role holds by default, and that is not owner-only, admin-only or self-service, and does not administer access, accounts, settings or the platform. Add-on modules give their permissions through operator roles instead. Example: `users.students.readSensitive` for TEACHER (still limited to their own sections).
- **Applied everywhere:** every route guard (`authorize`) and every check in the services (`hasPermission`), and the access view the web app builds its menus from (`/administration/access/me/access`, source `POLICY` for an added permission). A change applies to the next request of everyone with that role. Operator roles and module ownership given to a person are not affected by a policy.
- **Audited:** each change is in the audit trail with the keys taken and added.
