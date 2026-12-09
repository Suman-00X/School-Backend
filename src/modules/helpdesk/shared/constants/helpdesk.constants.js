/* The helpdesk: anyone signed in raises a ticket (a query, request, complaint, grievance or
   suggestion) in a category; the category's handlers work it. Types, priorities, statuses and
   raiser groups are database enums; timeline event kinds are checked here only, so the list
   can grow without a migration. */
export const TICKET_TYPES = ["QUERY", "REQUEST", "COMPLAINT", "GRIEVANCE", "SUGGESTION"];

export const TICKET_TYPE_LABELS = {
  QUERY: "Query",
  REQUEST: "Request",
  COMPLAINT: "Complaint",
  GRIEVANCE: "Grievance",
  SUGGESTION: "Suggestion"
};

export const TICKET_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"];

/* OPEN -> IN_PROGRESS -> ON_HOLD (waiting on the raiser) -> RESOLVED -> CLOSED.
   REOPENED: the raiser reopened a resolved ticket. CANCELLED: the raiser withdrew it. */
export const TICKET_STATUSES = ["OPEN", "IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED", "REOPENED", "CANCELLED"];

export const TICKET_STATUS_LABELS = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  ON_HOLD: "On hold",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  REOPENED: "Reopened",
  CANCELLED: "Withdrawn"
};

/* Still being worked on (the raiser can reply and withdraw; handlers can assign and transfer) */
export const ACTIVE_STATUSES = ["OPEN", "IN_PROGRESS", "ON_HOLD", "REOPENED"];
/* SLA disabled (D-89): the SLA clock ran in these; ON_HOLD paused it (waiting on the raiser)
export const RUNNING_STATUSES = ["OPEN", "IN_PROGRESS", "REOPENED"];
*/
export const FINISHED_STATUSES = ["RESOLVED", "CLOSED", "CANCELLED"];

/* What handlers may move a ticket to, from each status. RESOLVED -> IN_PROGRESS takes a
   resolved ticket back up; the raiser's own moves (reopen, withdraw) are separate actions. */
export const NEXT_STATUSES = {
  OPEN: ["IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED"],
  REOPENED: ["IN_PROGRESS", "ON_HOLD", "RESOLVED", "CLOSED"],
  IN_PROGRESS: ["ON_HOLD", "RESOLVED", "CLOSED"],
  ON_HOLD: ["IN_PROGRESS", "RESOLVED", "CLOSED"],
  RESOLVED: ["IN_PROGRESS", "CLOSED"],
  CLOSED: [],
  CANCELLED: []
};

/* Who may raise in a category: families, students, teachers, and everyone else on the staff
   (office, accounts, the principal, module managers) */
export const RAISER_GROUPS = ["PARENT", "STUDENT", "TEACHER", "STAFF"];

export const RAISER_GROUP_LABELS = {
  PARENT: "Parents",
  STUDENT: "Students",
  TEACHER: "Teachers",
  STAFF: "Non-teaching staff"
};

/* The raiser can reopen a resolved ticket for this long; after it, the ticket closes itself */
export const REOPEN_WINDOW_DAYS = 7;
export const AUTO_CLOSE_DAYS = 7;

/* Files per ticket (the raiser's) and per reply */
export const MAX_TICKET_ATTACHMENTS = 10;
export const MAX_MESSAGE_ATTACHMENTS = 5;

/* The ticket's timeline. Public kinds are shown to the raiser too. */
export const EVENT_KINDS = [
  "CREATED",
  "ASSIGNED",
  "UNASSIGNED",
  "STATUS_CHANGED",
  "TRANSFERRED",
  "PRIORITY_CHANGED",
  "TYPE_CHANGED",
  "REOPENED",
  "RATED",
  "WITHDRAWN",
  "AUTO_CLOSED"
];
export const PUBLIC_EVENT_KINDS = [
  "CREATED",
  "STATUS_CHANGED",
  "TRANSFERRED",
  "REOPENED",
  "RATED",
  "WITHDRAWN",
  "AUTO_CLOSED"
];

/* Categories a school starts with (seeded by the migration for existing schools, and on first
   use for new ones). Handlers are added by the school.
   SLA disabled (D-89): the default first-response / resolution hours (calendar hours) were
   Fees & payments 24/72; Transport 24/72; Academics 24/120; Exams & results 24/72; Hostel 24/72;
   Facilities & maintenance 24/120; Portal & login 8/48; Staff conduct 24/168; Bullying & safety
   4/72; HR & payroll 24/120; Other 48/168. */
const EVERYONE = ["PARENT", "STUDENT", "TEACHER", "STAFF"];
const FAMILIES = ["PARENT", "STUDENT"];
export const DEFAULT_CATEGORIES = [
  {
    name: "Fees & payments",
    description: "Invoices, payments, receipts, refunds and concessions",
    raiserGroups: FAMILIES
  },
  {
    name: "Transport",
    description: "Bus routes, stops, timings and drivers",
    raiserGroups: EVERYONE
  },
  {
    name: "Academics",
    description: "Classes, homework, teaching and the timetable",
    raiserGroups: FAMILIES
  },
  {
    name: "Exams & results",
    description: "Exam schedules, marks, report cards and admit cards",
    raiserGroups: FAMILIES
  },
  {
    name: "Hostel",
    description: "Rooms, mess and hostel life",
    raiserGroups: FAMILIES
  },
  {
    name: "Facilities & maintenance",
    description: "Classrooms, washrooms, water, electricity and repairs",
    raiserGroups: EVERYONE
  },
  {
    name: "Portal & login",
    description: "Signing in, passwords and problems with the app",
    raiserGroups: EVERYONE
  },
  {
    name: "Staff conduct",
    description: "Concerns about how a member of staff behaved",
    raiserGroups: EVERYONE,
    allowAnonymous: true
  },
  {
    name: "Bullying & safety",
    description: "Bullying, harassment or anything that makes a child feel unsafe",
    raiserGroups: EVERYONE,
    allowAnonymous: true
  },
  {
    name: "HR & payroll",
    description: "Salary, payslips, leave balances and other HR matters",
    raiserGroups: ["TEACHER", "STAFF"]
  },
  {
    name: "Other",
    description: "Anything that fits no other category",
    raiserGroups: EVERYONE
  }
];

/* FAQs a school starts with (seeded by the migration for existing schools, and on first read
   for new ones), published, filed under the default category of that name (if it exists) */
export const DEFAULT_FAQS = [
  {
    question: "How do I pay my child's fees online?",
    answer:
      "Open My school, pick your child and choose Fees. Each invoice shows what is due; choose Pay to pay online, if the school takes online payments. You can also pay at the school office.\n\nThe receipt is on the same page as soon as the payment goes through.",
    category: "Fees & payments",
    audience: FAMILIES
  },
  {
    question: "Where do I find a fee receipt?",
    answer:
      "Open My school, pick your child and choose Fees. Every payment in the list has a Receipt button that downloads the receipt as a PDF.",
    category: "Fees & payments",
    audience: FAMILIES
  },
  {
    question: "I forgot my password. How do I sign in?",
    answer:
      "On the sign-in page choose Forgot password? and enter the email address the school has for you. You will get a link to set a new password.\n\nIf no email arrives, or the school does not have your email address, raise a ticket in Portal & login or contact the school office.",
    category: "Portal & login",
    audience: EVERYONE
  },
  {
    question: "Where can I see my child's bus route and stop?",
    answer:
      "Open My school, pick your child and choose Transport & hostel: it shows the bus route and the stop. To change the stop, raise a ticket in Transport.",
    category: "Transport",
    audience: FAMILIES
  },
  {
    question: "How do I tell the school my child will be absent?",
    answer:
      "Open My school, pick your child and choose Leave, then Apply for leave. The class teacher approves it, and the absence is excused.",
    category: "Academics",
    audience: ["PARENT"]
  },
  {
    question: "Where do I find my payslips and leave balance?",
    answer:
      "Open My school: My payslips has every payslip as a PDF, and My leave shows your leave balances and requests.",
    category: "HR & payroll",
    audience: ["TEACHER", "STAFF"]
  },
  {
    question: "Can I raise a complaint without giving my name?",
    answer:
      "Yes, in the categories that allow it (such as Staff conduct and Bullying & safety): tick Stay anonymous when you raise the ticket. Your name is hidden from school staff, including the people handling it; you still follow it and reply as usual. An anonymous ticket can't name a student.",
    category: null,
    audience: EVERYONE
  },
  {
    question: "What happens after I raise a ticket?",
    answer:
      "The team for its category picks it up and replies on the ticket; you get a notification each time. When it is resolved you can rate how it went, or reopen it within 7 days if the problem is not solved.",
    category: null,
    audience: EVERYONE
  }
];
