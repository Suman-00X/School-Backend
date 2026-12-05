/* Who may call each sensitive endpoint group: the product's intent, maintained BY HAND.

   Do not generate or "sync" this file from the permission catalogue (the permissions/ folders under src).
   It is the independent statement the code is checked against (AUD-025): if a change to a
   permission makes a test of 60-expected-access.suite.js fail, either the change is a
   mistake, or the product's intent changed, and then this file is edited in the same
   review, with the reason in the row's `why`.

   Sources: the plain-language role descriptions (audit report 19, "The roles, in plain
   language") and the intended role reach in audit report 15 (sections 1 and 8), plus the
   decisions they cite (need-to-know AR-C2A-1/2, AUD-067 restricted documents).

   Row:
     group    what is protected
     allowed  the built-in roles that may call it; every other built-in role must be refused
     why      the intent, in plain words
     requests [method, path] under /api/v1. {placeholders} are real records of the seeded
              school (test/helpers/seeded-school.js); {missing} is a well-formed id that does
              not exist, used on writes so an allowed role never changes anything.
     fields   (optional) the record is readable more widely, but these keys only for `allowed`
              (`readers`: who may read the record at all)

   A refused role gets 403 (the permission check). An allowed role gets past it: 200 on a
   read, and on a write a validation or not-found answer (the requests carry no valid body).
   Owner-type and scope rules that answer 404 are written as `notFound` (refused without
   confirming the record exists). */

export const ROLES = [
  "ADMIN",
  "PRINCIPAL",
  "ACCOUNTANT",
  "STAFF",
  "HR_MANAGER",
  "LIBRARIAN",
  "TRANSPORT_MANAGER",
  "HOSTEL_MANAGER",
  "INVENTORY_MANAGER",
  "HELPDESK_MANAGER",
  "TEACHER",
  "PARENT",
  "STUDENT"
];

const MODULE_MANAGERS = [
  "HR_MANAGER",
  "LIBRARIAN",
  "TRANSPORT_MANAGER",
  "HOSTEL_MANAGER",
  "INVENTORY_MANAGER",
  "HELPDESK_MANAGER"
];
const EMPLOYEES = ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF", ...MODULE_MANAGERS, "TEACHER"];

export const EXPECTED_ACCESS = [
  /* ---------------- money ---------------- */
  {
    group: "money: fee invoices, payments and a student's statement (read)",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF"],
    why: "The accountant handles money, the front office helps at the fee counter, management oversees; nobody else sees a family's fees",
    requests: [
      ["GET", "/finance/invoices"],
      ["GET", "/finance/invoices/{invoiceId}"],
      ["GET", "/finance/payments"],
      ["GET", "/finance/payments/{paymentId}"],
      ["GET", "/finance/students/{studentId}/statement"]
    ]
  },
  {
    group: "money: take a payment at the counter",
    allowed: ["ADMIN", "ACCOUNTANT", "STAFF"],
    why: "Fee collection is the accountant's and the front office's job; the principal oversees but does not handle cash",
    requests: [["POST", "/finance/invoices/{missing}/payments"]]
  },
  {
    group: "money: refund a payment",
    allowed: ["ADMIN", "ACCOUNTANT"],
    why: "The accountant issues refunds; the front office takes fees but never pays money out",
    requests: [["POST", "/finance/payments/{missing}/refunds"]]
  },
  {
    group: "money: void a payment",
    allowed: ["ADMIN"],
    why: "Undoing recorded money is the administrator's alone",
    requests: [["POST", "/finance/payments/{missing}/void"]]
  },
  {
    group: "money: issue and cancel invoices, waive late fees",
    allowed: ["ADMIN", "ACCOUNTANT"],
    why: "Billing belongs to the accountant",
    requests: [
      ["POST", "/finance/invoices/generation"],
      ["POST", "/finance/invoices/{missing}/cancellation"],
      ["POST", "/finance/invoices/{missing}/late-fee-waiver"]
    ]
  },
  {
    group: "money: online payment gateway keys",
    allowed: ["ADMIN"],
    why: "The school's gateway account and its secrets are technical setup",
    requests: [
      ["GET", "/finance/payment-settings"],
      ["PUT", "/finance/payment-settings"]
    ]
  },
  {
    group: "money: finance settings (change)",
    allowed: ["ADMIN"],
    why: "The accountant can look at finance settings but not change them",
    requests: [["PATCH", "/finance/settings"]]
  },
  {
    group: "money: finance settings (read)",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF"],
    why: "Those who handle or oversee fees read the fee rules",
    requests: [["GET", "/finance/settings"]]
  },
  {
    group: "money: the ledger",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT"],
    why: "Books of account: the accountant and management, not the front office",
    requests: [
      ["GET", "/finance/ledger/accounts"],
      ["GET", "/finance/ledger/journal-entries"]
    ]
  },
  {
    group: "money: fee dashboards and fee exports",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT"],
    why: "Fee reports are for the accountant and management",
    requests: [
      ["GET", "/reports/dashboards/fees"],
      ["GET", "/reports/exports/fee-defaulters"]
    ]
  },

  /* ---------------- payroll ---------------- */
  {
    group: "payroll: salaries and payroll runs (read)",
    allowed: ["ADMIN", "ACCOUNTANT", "HR_MANAGER"],
    why: "Salaries are seen by HR (payroll) and the accountant (pays them); not by teachers, office staff or the other managers",
    requests: [
      ["GET", "/hr/employee-salaries"],
      ["GET", "/hr/payroll-runs"]
    ]
  },
  {
    group: "payroll: set salaries, run and finalise payroll",
    allowed: ["ADMIN", "ACCOUNTANT", "HR_MANAGER"],
    why: "HR prepares payroll, the accountant pays it",
    requests: [
      ["POST", "/hr/employee-salaries"],
      ["POST", "/hr/payroll-runs"],
      ["POST", "/hr/payroll-runs/{missing}/finalization"]
    ]
  },

  /* ---------------- academics ---------------- */
  {
    group: "marks: enter or delete marks",
    allowed: ["ADMIN", "PRINCIPAL", "TEACHER"],
    why: "Teachers enter marks (their own papers: 63-teacher-scope), the principal runs exams; the office, accountant and managers never",
    requests: [
      ["POST", "/academics/marks"],
      ["POST", "/academics/marks/bulk"],
      ["DELETE", "/academics/marks/{missing}"]
    ]
  },
  {
    group: "marks: read marks",
    allowed: ["ADMIN", "PRINCIPAL", "TEACHER"],
    why: "The accountant, HR and the helpdesk 'cannot see marks'",
    requests: [["GET", "/academics/marks?sectionId={sectionId}&examId={examId}"]]
  },
  {
    group: "attendance: take a register",
    allowed: ["ADMIN", "PRINCIPAL", "TEACHER"],
    why: "Teachers mark attendance; management can correct it",
    requests: [["POST", "/academics/attendance"]]
  },
  {
    group: "attendance: a student's attendance history",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF", "TEACHER"],
    why: "Attendance histories are for the office, management and teachers; module managers and the accountant have no academic duty (AUD-017)",
    requests: [["GET", "/academics/attendance/students/{studentId}"]]
  },
  {
    group: "certificates: issue (bonafide, character, transfer)",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "The front office issues certificates, the principal signs them",
    requests: [["POST", "/academics/certificates"]]
  },

  /* ---------------- people ---------------- */
  {
    group: "students: the directory",
    allowed: EMPLOYEES,
    why: "Every employee can look up students (teachers only their own sections); families never see the directory",
    requests: [
      ["GET", "/users/students"],
      ["GET", "/users/students/{studentId}"]
    ]
  },
  {
    group: "students: sensitive personal fields (category, religion, mother tongue, APAAR id)",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    readers: EMPLOYEES,
    fields: ["category", "religion", "motherTongue", "apaarId"],
    why: "The office and management keep the admission record; managers, the accountant and teachers look students up without those fields",
    requests: [["GET", "/users/students/{studentId}"]]
  },
  {
    group: "students: admit and edit",
    allowed: ["ADMIN", "STAFF"],
    why: "The front office admits and updates students",
    requests: [
      ["POST", "/users/students"],
      ["PATCH", "/users/students/{missing}"]
    ]
  },
  {
    group: "parents: guardian records",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF"],
    why: "Those who deal with families (office, fees, management)",
    requests: [
      ["GET", "/users/parents"],
      ["GET", "/users/parents/{parentId}"]
    ]
  },
  {
    group: "parents: occupation and annual income",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    readers: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF"],
    fields: ["occupation", "annualIncome"],
    why: "A family's income is for the office and management only",
    requests: [["GET", "/users/parents/{parentId}"]]
  },
  {
    group: "staff: staff records",
    allowed: ["ADMIN", "HR_MANAGER"],
    why: "Owner decision 2026-12-05: staff records are the administrator's and the HR manager's, not the principal's",
    requests: [
      ["GET", "/users/staff"],
      ["GET", "/users/staff/{staffId}"]
    ]
  },
  {
    group: "staff: the teacher directory",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "Teachers 'cannot see staff lists'; the office arranges classes and cover with management",
    requests: [["GET", "/users/teachers"]]
  },
  {
    group: "staff: every employee's leave requests",
    allowed: ["ADMIN", "PRINCIPAL", "HR_MANAGER"],
    why: "HR looks after leave and the principal approves it; everyone else sees only their own (under /hr/me)",
    requests: [["GET", "/hr/leave-requests"]]
  },
  {
    group: "staff: add, edit or deactivate staff",
    allowed: ["ADMIN", "HR_MANAGER"],
    why: "Owner decision 2026-12-05: the HR manager keeps staff records too, except administrators, principals and HR managers (and role changes), which stay the administrator's (09b checks those refusals)",
    requests: [
      ["POST", "/users/staff"],
      ["PATCH", "/users/staff/{missing}"],
      ["DELETE", "/users/staff/{missing}"]
    ]
  },
  {
    group: "accounts: edit, deactivate, change role",
    allowed: ["ADMIN"],
    why: "Account administration is the administrator's alone",
    requests: [
      ["PATCH", "/users/{missing}"],
      ["DELETE", "/users/{missing}"],
      ["PUT", "/users/{missing}/role"]
    ]
  },

  /* ---------------- administration ---------------- */
  {
    group: "audit log",
    allowed: ["ADMIN"],
    why: "The administrator reads who did what; the principal cannot see the audit log",
    requests: [["GET", "/administration/audit-logs"]]
  },
  {
    group: "activity logs of the core modules",
    allowed: ["ADMIN"],
    why: "Per-module activity logs are audit data",
    requests: [
      ["GET", "/finance/activity"],
      ["GET", "/users/activity"]
    ]
  },
  {
    group: "access control: role policies",
    allowed: ["ADMIN"],
    why: "The administrator decides who gets which role and permission",
    requests: [
      ["GET", "/administration/access/role-policies"],
      ["PUT", "/administration/access/role-policies/NO_SUCH_ROLE"]
    ]
  },
  {
    group: "access control: operator roles of the add-on modules",
    allowed: ["ADMIN", ...MODULE_MANAGERS],
    why: "A module manager hands out roles in their own module (D-51); the principal, office, accountant and teachers do not",
    requests: [
      ["GET", "/administration/access/operator-roles"],
      ["POST", "/administration/access/operator-roles"]
    ]
  },
  {
    group: "settings: change the school's settings",
    allowed: ["ADMIN"],
    why: "Technical setup; the principal cannot change it",
    requests: [["PATCH", "/administration/settings"]]
  },
  {
    group: "settings: read the school's settings",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "STAFF", ...MODULE_MANAGERS],
    why: "Staff read the school profile; teachers 'cannot see school settings'",
    requests: [["GET", "/administration/settings"]]
  },
  {
    group: "imports: bulk student imports",
    allowed: ["ADMIN", "STAFF"],
    why: "Admissions in bulk belong to the front office",
    requests: [["POST", "/administration/imports/students"]]
  },
  {
    group: "imports: the list of imports, and mapping, checking and starting one",
    allowed: ["ADMIN", "STAFF", "ACCOUNTANT", "LIBRARIAN", "INVENTORY_MANAGER"],
    why: "Moving in from another system (AR-W2D-1): each office imports its own records and sees only the kinds it may import",
    requests: [
      ["GET", "/administration/imports"],
      ["GET", "/administration/imports/types"],
      ["PATCH", "/administration/imports/{missing}"],
      ["POST", "/administration/imports/{missing}/start"]
    ]
  },
  {
    group: "imports: teachers and staff",
    allowed: ["ADMIN"],
    why: "Employee accounts are the administrator's (AR-W2D-1)",
    requests: [["POST", "/administration/imports/staff"]]
  },
  {
    group: "imports: opening fee balances and past payments",
    allowed: ["ADMIN", "ACCOUNTANT"],
    why: "Money brought over from the old system is the accountant's (AR-W2D-1)",
    requests: [
      ["POST", "/administration/imports/fee-balances"],
      ["POST", "/administration/imports/past-payments"]
    ]
  },
  {
    group: "imports: library books",
    allowed: ["ADMIN", "LIBRARIAN"],
    why: "The catalogue is the librarian's (AR-W2D-1)",
    requests: [["POST", "/administration/imports/library-books"]]
  },
  {
    group: "imports: opening stock",
    allowed: ["ADMIN", "INVENTORY_MANAGER"],
    why: "Stock is the inventory manager's (AR-W2D-1)",
    requests: [["POST", "/administration/imports/inventory-stock"]]
  },
  {
    group: "sign-in slips: issue a first sign-in slip",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "The school office hands families their first sign-in on paper; a slip opens an account, so nobody else may print one",
    requests: [["POST", "/auth/sign-in-slips"]]
  },
  {
    group: "messaging: the school's SMS, WhatsApp and email senders and templates",
    allowed: ["ADMIN"],
    why: "Sender ids, DLT templates and access tokens are technical setup (AUD-033)",
    requests: [["PATCH", "/communication/messaging/settings"]]
  },
  {
    group: "messaging: read the senders, templates and monthly usage",
    allowed: ["ADMIN", "PRINCIPAL"],
    why: "Management sees what the school's messages cost and how they are sent (AUD-033)",
    requests: [
      ["GET", "/communication/messaging/settings"],
      ["GET", "/communication/messaging/usage"]
    ]
  },
  {
    group: "privacy: erasure of personal data",
    allowed: ["ADMIN"],
    why: "Irreversible; the administrator only",
    requests: [
      ["GET", "/privacy/erasures"],
      ["POST", "/privacy/erasures"]
    ]
  },
  {
    group: "exports: the student register",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "A whole-school list of children leaves the system: office and management",
    requests: [["GET", "/reports/exports/students"]]
  },
  {
    group: "communication: write announcements",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "The principal and the office address the school",
    requests: [["POST", "/communication/announcements"]]
  },

  /* ---------------- documents ---------------- */
  {
    group: "documents: upload",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    why: "The front office files documents, and the principal may too (D-33; owner decision 2026-12-05)",
    requests: [["POST", "/files"]]
  },
  {
    group: "documents: delete",
    allowed: ["ADMIN", "STAFF"],
    why: "Deleting removes the bytes at once; the front office and the administrator only",
    requests: [["DELETE", "/files/{missing}"]]
  },
  {
    group: "documents: a student's identity or medical document (restricted)",
    allowed: ["ADMIN", "PRINCIPAL", "STAFF"],
    notFound: [...MODULE_MANAGERS, "ACCOUNTANT"],
    why: "Birth certificates, ID proofs and medical papers: the office and management; never module managers or the accountant (AUD-067)",
    requests: [["GET", "/files/{studentFileId}/download-url"]]
  },
  {
    group: "documents: a staff member's document",
    allowed: ["ADMIN", "HR_MANAGER"],
    notFound: [
      "PRINCIPAL",
      "ACCOUNTANT",
      "STAFF",
      "LIBRARIAN",
      "TRANSPORT_MANAGER",
      "HOSTEL_MANAGER",
      "INVENTORY_MANAGER",
      "HELPDESK_MANAGER"
    ],
    why: "HR looks after staff records; the office files student papers, not staff ones",
    requests: [["GET", "/files/{staffFileId}/download-url"]]
  },

  /* ---------------- add-on modules ---------------- */
  {
    group: "library: manage books",
    allowed: ["ADMIN", "LIBRARIAN"],
    why: "The librarian runs the library",
    requests: [["POST", "/library/books"]]
  },
  {
    group: "transport: route roster with parents' phone numbers",
    allowed: ["ADMIN", "PRINCIPAL", "ACCOUNTANT", "TRANSPORT_MANAGER"],
    why: "The transport manager prints rosters with parent contacts; the accountant bills transport",
    requests: [["GET", "/transport/routes/{routeId}/roster"]]
  },
  {
    group: "hostel: allocate beds",
    allowed: ["ADMIN", "HOSTEL_MANAGER"],
    why: "The hostel manager decides who sleeps where",
    requests: [["POST", "/hostel/allocations"]]
  },
  {
    group: "inventory: move stock",
    allowed: ["ADMIN", "INVENTORY_MANAGER"],
    why: "The inventory manager runs the store room",
    requests: [["POST", "/inventory/items/{missing}/movements"]]
  },
  {
    group: "helpdesk: create categories",
    allowed: ["ADMIN", "HELPDESK_MANAGER"],
    why: "Owner decision 2026-12-05: the helpdesk manager creates and edits categories (amends D-89)",
    requests: [
      ["POST", "/helpdesk/categories"],
      ["PATCH", "/helpdesk/categories/{missing}"]
    ]
  },
  {
    group: "helpdesk: remove categories",
    allowed: ["ADMIN"],
    why: "Removing a category stays the administrator's (D-89; not changed by the 2026-12-05 decision)",
    requests: [["DELETE", "/helpdesk/categories/{missing}"]]
  },
  {
    group: "helpdesk: dashboard",
    allowed: ["ADMIN", "HELPDESK_MANAGER"],
    why: "The helpdesk manager sees the helpdesk dashboard",
    requests: [["GET", "/helpdesk/reports/summary"]]
  },

  /* ---------------- family portal ---------------- */
  {
    group: "portal: a family's children",
    allowed: ["PARENT", "STUDENT"],
    why: "The portal is for families; staff use the staff pages",
    requests: [["GET", "/me/students"]]
  }
];
