import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";

/* What GET /api/v1/me/overview answers (O2): the family home in one read. students and
   attendanceAlerts are what /me/students and /me/attendance-alerts answer. */

const status = z.string().describe("Attendance status: PRESENT, ABSENT, LATE, HALF_DAY or EXCUSED");

/* A year the student was enrolled in (any status) */
const FamilyOverviewYear = z.object({
  academicYearId: wire.id(),
  yearName: z.string(),
  startDate: wire.date(),
  endDate: wire.date(),
  isCurrent: z.boolean(),
  archived: z.boolean(),
  sectionId: wire.id(),
  section: z.string().nullable(),
  rollNumber: z.string().nullable(),
  status: z.string()
});

/* The signed-in student, or one of a parent's linked children */
export const FamilyOverviewStudent = named(
  "FamilyOverviewStudent",
  z.object({
    id: wire.id(),
    /* The child's own account */
    userId: wire.id(),
    studentCode: z.string(),
    admissionNumber: z.string().nullable(),
    firstName: z.string(),
    lastName: z.string(),
    /* null: not enrolled this year, or the school has no current year */
    current: z
      .object({
        academicYearId: wire.id(),
        sectionId: wire.id(),
        section: z.string().nullable(),
        rollNumber: z.string().nullable(),
        status: z.string()
      })
      .nullable(),
    /* Newest first */
    years: z.array(FamilyOverviewYear)
  })
);

/* Children under the school's low-attendance threshold this year */
export const FamilyAttendanceAlerts = named(
  "FamilyAttendanceAlerts",
  z.object({
    asOf: wire.date(),
    threshold: z.number(),
    minDays: z.number().int(),
    students: z.array(
      z.object({
        studentId: wire.id(),
        firstName: z.string(),
        lastName: z.string(),
        section: z.string().nullable(),
        percentage: z.number().nullable(),
        basis: z.enum(["DAYS", "PERIODS"]),
        attendedDays: z.number(),
        countedDays: z.number(),
        /* Fully attended days (or periods) in a row that bring the student back to the threshold */
        toRecover: z.object({ unit: z.enum(["DAYS", "PERIODS"]), count: z.number().int() }).nullable()
      })
    )
  })
);

/* One child's card on the family home; a part is null when the caller may not see that page,
   or (attendance, homework, diary) when the child is not enrolled this year */
export const FamilyOverviewSummary = named(
  "FamilyOverviewSummary",
  z.object({
    studentId: wire.id(),
    attendance: z
      .object({
        /* Today's status, null: not marked yet */
        today: status.nullable(),
        /* Days of the current month: present (late and half days included) and absent */
        month: z.object({ present: z.number().int(), absent: z.number().int() }),
        /* For the year so far */
        percentage: z.number().nullable()
      })
      .nullable(),
    fees: z
      .object({
        currency: z.string(),
        balance: wire.money(),
        overdue: wire.money(),
        /* The year's invoices, cancelled ones too */
        invoices: z.number().int(),
        /* An invoice with a balance that can be paid */
        payable: z.boolean(),
        /* The school takes payments online (else at the fee counter) */
        onlinePayments: z.boolean()
      })
      .nullable(),
    homework: z
      .object({
        pending: z.number().int(),
        next: z.object({ id: wire.id(), title: z.string(), dueDate: wire.date() }).nullable()
      })
      .nullable(),
    diary: z
      .object({
        /* Days of the last week with entries not signed yet, or changed since */
        toSign: z.number().int(),
        /* The latest day of the last week with entries */
        latest: wire.date().nullable()
      })
      .nullable()
  })
);

export const FamilyOverview = named(
  "FamilyOverview",
  z.object({
    /* The school's today */
    today: wire.date(),
    students: z.array(FamilyOverviewStudent),
    attendanceAlerts: FamilyAttendanceAlerts,
    /* One per student, in the same order */
    summaries: z.array(FamilyOverviewSummary)
  })
);

export const overviewResponses = { overview: FamilyOverview };
