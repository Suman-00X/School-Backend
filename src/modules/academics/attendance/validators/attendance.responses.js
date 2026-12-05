import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import { ATTENDANCE_KINDS, ATTENDANCE_MODES, ATTENDANCE_STATUSES } from "../../shared/constants/academic.constants.js";

/* What /api/v1/academics/attendance answers (AUD-174) */

const Mode = z.enum(ATTENDANCE_MODES);
const Kind = z.enum(ATTENDANCE_KINDS);
const Status = z.enum(ATTENDANCE_STATUSES);
const Basis = z.enum(["DAYS", "PERIODS"]).describe("PERIODS when every working day of the range was period-wise");
const SubjectRef = z.object({ id: wire.id(), subjectName: z.string() });
const SectionRef = z.object({ id: wire.id(), sectionName: z.string(), className: z.string() });
/* Marks per status, every status present */
const StatusCounts = z.object(Object.fromEntries(ATTENDANCE_STATUSES.map(status => [status, z.number().int()])));
const percentage = () => z.number().nullable().describe("One decimal; null when nothing counts yet");

/* The school's edit window, override roles, thresholds, and its mode today and to come */
export const AttendancePolicy = named(
  "AttendancePolicy",
  record({
    /* A register can be changed until this many days after its date */
    editWindowDays: z.number().int(),
    /* Who may change a locked register (with a reason) */
    overrideRoles: z.array(z.string()),
    /* Period-wise days: % of periods attended for the day to count as present */
    periodPresenceThreshold: z.number().int(),
    /* Low attendance: under this %, after lowAttendanceMinDays counted days */
    lowAttendanceThreshold: z.number().int(),
    lowAttendanceMinDays: z.number().int(),
    /* The mode in force today */
    mode: Mode,
    /* Mode changes still to come */
    scheduled: z.array(z.object({ mode: Mode, effectiveFrom: wire.date() }))
  })
);

export const AttendancePolicyUpdate = named(
  "AttendancePolicyUpdate",
  AttendancePolicy.extend({
    /* The mode change this update scheduled (null: none) */
    change: z.object({ mode: Mode, effectiveFrom: wire.date() }).nullable()
  })
);

/* A free period as shown with a day's registers; names are null when the account is gone */
export const AttendanceFreeMark = named(
  "AttendanceFreeMark",
  z.object({
    id: wire.id(),
    reason: z.string(),
    markedBy: wire.id(),
    markedByName: z.string().nullable(),
    markedAt: wire.dateTime()
  })
);

/* A locked register (or free period) changed by an override role */
export const AttendanceLockOverride = named(
  "AttendanceLockOverride",
  z.object({ reason: z.string(), by: wire.id(), byName: z.string().nullable(), at: wire.dateTime() })
);

/* POST /attendance: 201 for a new register, 200 when one was retaken */
export const AttendanceRecorded = named(
  "AttendanceRecorded",
  z.object({
    created: z.boolean(),
    /* A locked register changed by an override role */
    overridden: z.boolean(),
    session: z.object({
      id: wire.id(),
      sectionId: wire.id(),
      sectionName: z.string(),
      date: wire.date(),
      mode: Mode,
      kind: Kind,
      periodNumber: z.number().int(),
      label: z.string(),
      subject: SubjectRef.nullable(),
      takenBy: wire.id(),
      takenByName: z.string().nullable(),
      substitute: z.boolean(),
      /* The register's new version, for the next save */
      version: wire.dateTime()
    }),
    summary: z.object({
      rosterSize: z.number().int(),
      marked: z.number().int(),
      unmarked: z.number().int(),
      counts: StatusCounts
    })
  })
);

/* One register of a section's day ("DAY", "FN", "AN", "P1" …) */
export const AttendanceRegisterSlot = named(
  "AttendanceRegisterSlot",
  z.object({
    key: z.string(),
    kind: Kind,
    periodNumber: z.number().int(),
    label: z.string(),
    /* The subject taught, else the timetable's */
    subject: SubjectRef.nullable(),
    /* The timetabled teacher (period registers) */
    teacher: z.object({ id: wire.id(), name: z.string() }).nullable(),
    taken: z.boolean(),
    takenAt: wire.dateTime().nullable(),
    /* The register's version (null: not taken): send it back as `version` when saving */
    version: wire.dateTime().nullable(),
    takenBy: wire.id().nullable(),
    takenByName: z.string().nullable(),
    substitute: z.boolean(),
    free: AttendanceFreeMark.nullable(),
    lockOverride: AttendanceLockOverride.nullable()
  })
);

/* GET /register: one register (with kind, or in DAILY mode) or the whole day */
export const AttendanceRegister = named(
  "AttendanceRegister",
  z.object({
    section: SectionRef,
    date: wire.date(),
    mode: Mode,
    /* null: the whole day */
    kind: Kind.nullable(),
    periodNumber: z.number().int().nullable(),
    taken: z.boolean(),
    takenAt: wire.dateTime().nullable(),
    /* The register's version (null: not taken): send it back as `version` when saving */
    version: wire.dateTime().nullable(),
    takenBy: wire.id().nullable(),
    takenByName: z.string().nullable(),
    substitute: z.boolean(),
    free: AttendanceFreeMark.nullable(),
    /* Past the edit window: changing it needs an override role and a reason */
    locked: z.boolean(),
    editableUntil: wire.date(),
    lockOverride: AttendanceLockOverride.nullable(),
    registers: z.array(AttendanceRegisterSlot),
    students: z.array(
      z.object({
        studentId: wire.id(),
        rollNumber: z.string(),
        firstName: z.string(),
        lastName: z.string(),
        /* One register: the mark; whole day: the day status */
        status: Status.nullable(),
        /* One register only */
        remarks: z.string().nullable().optional(),
        /* Whole day only: the mark per register key */
        marks: z.record(z.string(), Status.nullable()).optional()
      })
    )
  })
);

/* DELETE /register/students/:studentId */
export const AttendanceMarkRemoved = named(
  "AttendanceMarkRemoved",
  z.object({
    studentId: wire.id(),
    sectionId: wire.id(),
    date: wire.date(),
    kind: Kind,
    periodNumber: z.number().int(),
    label: z.string(),
    /* It was the register's last mark, so the register is no longer taken */
    registerRemoved: z.boolean(),
    overridden: z.boolean()
  })
);

/* Periods held, attended (weighted) and excused */
const tally = { held: z.number().int(), attended: z.number(), excused: z.number().int() };
export const AttendanceTally = named("AttendanceTally", z.object({ ...tally, percentage: percentage() }));

/* A student's totals over the working days of a range */
const totals = {
  workingDays: z.number().int(),
  marked: z.number().int(),
  unmarked: z.number().int(),
  counts: StatusCounts,
  attendedDays: z.number(),
  countableDays: z.number(),
  dayPercentage: percentage(),
  /* Where periods were taken: their sum, and per subject */
  periods: AttendanceTally.nullable(),
  subjects: z
    .array(
      z.object({
        subjectId: wire.id(),
        name: z.string().nullable(),
        ...tally,
        percentage: percentage(),
        /* Days with at least one attended period of the subject */
        daysAttended: z.number().int()
      })
    )
    .nullable(),
  basis: Basis,
  /* The day percentage, or the period percentage when basis is PERIODS */
  percentage: percentage()
};

/* GET /summary: per-student totals of a section */
export const AttendanceSummary = named(
  "AttendanceSummary",
  z.object({
    section: SectionRef,
    from: wire.date(),
    to: wire.date(),
    workingDays: z.number().int(),
    modes: z.array(z.object({ mode: Mode, from: wire.date(), to: wire.date() })),
    basis: Basis,
    periodPresenceThreshold: z.number().int(),
    averagePercentage: percentage(),
    students: z.array(
      z.object({
        studentId: wire.id(),
        rollNumber: z.string(),
        firstName: z.string(),
        lastName: z.string(),
        ...totals
      })
    )
  })
);

/* GET /students/:studentId: the student's days and totals in an academic year */
export const StudentAttendance = named(
  "StudentAttendance",
  z.object({
    studentId: wire.id(),
    academicYearId: wire.id(),
    from: wire.date(),
    to: wire.date(),
    /* The mode on the last working day (null: no working day yet) */
    mode: Mode.nullable(),
    periodPresenceThreshold: z.number().int(),
    ...totals,
    /* Marked days only */
    days: z.array(
      z.object({
        date: wire.date(),
        status: Status,
        remarks: z.string().nullable(),
        /* The day's credit (1, 0.5 or 0) */
        attended: z.number(),
        /* Period-wise days: the day's periods (no percentage) */
        periods: z.object(tally).optional(),
        breakdown: z.array(
          z.object({
            kind: Kind,
            periodNumber: z.number().int(),
            label: z.string(),
            subject: SubjectRef.nullable(),
            status: Status.nullable(),
            remarks: z.string().nullable()
          })
        )
      })
    )
  })
);

const MissingFree = AttendanceFreeMark.extend({
  /* null for a leisure period (nobody marked it) */
  id: wire.id().nullable(),
  markedBy: wire.id().nullable(),
  markedAt: wire.dateTime().nullable(),
  /* The teacher was away and nobody was planned to cover it */
  leisure: z.boolean()
});

/* A register nobody took (or an expected period marked free) */
export const MissingRegister = named(
  "MissingRegister",
  z.object({
    date: wire.date(),
    section: z.object({ id: wire.id(), name: z.string() }),
    mode: Mode,
    kind: Kind,
    periodNumber: z.number().int(),
    label: z.string(),
    subject: SubjectRef.nullable(),
    /* Who answers for it (null: nobody with an active account) */
    responsible: z.object({ teacherId: wire.id(), userId: wire.id(), name: z.string() }).nullable(),
    responsibleAs: z.enum(["CLASS_TEACHER", "SUBSTITUTE", "TIMETABLED_TEACHER", "SUBJECT_TEACHER"]).nullable(),
    reason: z.string(),
    /* Past the edit window: taking it now needs an override role and a reason */
    locked: z.boolean(),
    editableUntil: wire.date(),
    /* freePeriods rows only */
    free: MissingFree.optional()
  })
);

/* GET /missing-registers */
export const MissingRegisters = named(
  "MissingRegisters",
  z.object({
    academicYearId: wire.id(),
    from: wire.date(),
    to: wire.date(),
    total: z.number().int(),
    /* Most missed first */
    byTeacher: z.array(z.object({ teacherId: wire.id(), name: z.string(), missing: z.number().int() })),
    unassigned: z.number().int(),
    registers: z.array(MissingRegister),
    /* Expected periods marked free (or leisure): no register was due */
    freePeriods: z.array(MissingRegister)
  })
);

/* GET /cover: my sections taking attendance by period today */
export const AttendanceCoverSections = named(
  "AttendanceCoverSections",
  z.object({
    date: wire.date(),
    mode: Mode,
    workingDay: z.boolean(),
    /* Empty unless the mode today is PERIOD_WISE */
    sections: z.array(
      z.object({
        id: wire.id(),
        label: z.string(),
        className: z.string(),
        /* Not one of my sections: I was planned to cover a period of it today */
        covering: z.boolean()
      })
    )
  })
);

/* GET /cover/:sectionId: one section's periods today */
export const AttendanceCoverSection = named(
  "AttendanceCoverSection",
  z.object({
    date: wire.date(),
    section: z.object({ id: wire.id(), label: z.string() }),
    periods: z.array(
      z.object({
        periodNumber: z.number().int(),
        name: z.string(),
        /* "08:00:00" */
        startTime: z.string(),
        endTime: z.string(),
        timetabled: z
          .object({
            subject: SubjectRef,
            teacher: z.object({ id: wire.id(), name: z.string().nullable() }).nullable()
          })
          .nullable(),
        taken: z.boolean(),
        takenBy: wire.id().nullable(),
        takenByName: z.string().nullable(),
        substitute: z.boolean(),
        subjectTaught: SubjectRef.nullable(),
        free: AttendanceFreeMark.nullable(),
        /* How the absent teacher's lesson is covered today (substitution planning) */
        planned: z
          .object({
            kind: z.string(),
            substitute: z.object({ id: wire.id(), name: z.string() }).nullable(),
            subject: SubjectRef.nullable(),
            activity: z.string().nullable()
          })
          .nullable()
      })
    ),
    /* Subjects taught in the section, for the subject picker */
    subjects: z.array(SubjectRef)
  })
);

/* A free period: no register, counted in nobody's attendance */
export const AttendanceFreePeriod = named(
  "AttendanceFreePeriod",
  z.object({
    id: wire.id(),
    section: z.object({ id: wire.id(), label: z.string() }),
    date: wire.date(),
    periodNumber: z.number().int(),
    label: z.string(),
    reason: z.string(),
    markedBy: wire.id(),
    markedByName: z.string().nullable(),
    markedAt: wire.dateTime(),
    lockOverride: AttendanceLockOverride.nullable()
  })
);

/* GET /low-attendance: students under the school's threshold this year, by section */
export const LowAttendance = named(
  "LowAttendance",
  z.object({
    academicYearId: wire.id(),
    asOf: wire.date(),
    threshold: z.number().int(),
    minDays: z.number().int(),
    total: z.number().int(),
    /* Only sections with someone below; the teacher's own (class teacher) sections first */
    sections: z.array(
      z.object({
        section: z.object({ id: wire.id(), name: z.string() }),
        /* The teacher's part in the section; null for school-wide roles */
        role: z.enum(["CLASS_TEACHER", "DEPUTY", "SUBJECT"]).nullable(),
        students: z.array(
          z.object({
            studentId: wire.id(),
            rollNumber: z.string(),
            firstName: z.string(),
            lastName: z.string(),
            percentage: z.number(),
            basis: Basis,
            attendedDays: z.number(),
            /* Days the student was marked (untaken registers are left out) */
            countedDays: z.number(),
            /* Full days (or periods) in a row that bring the student back to the threshold */
            toRecover: z.object({ unit: Basis, count: z.number().int() }).nullable()
          })
        )
      })
    )
  })
);

export const attendanceResponses = {
  policy: AttendancePolicy,
  policyUpdated: AttendancePolicyUpdate,
  recorded: AttendanceRecorded,
  register: AttendanceRegister,
  markRemoved: AttendanceMarkRemoved,
  summary: AttendanceSummary,
  missing: MissingRegisters,
  coverSections: AttendanceCoverSections,
  coverSection: AttendanceCoverSection,
  freePeriod: AttendanceFreePeriod,
  freePeriods: z.array(AttendanceFreePeriod),
  lowAttendance: LowAttendance,
  student: StudentAttendance
};
