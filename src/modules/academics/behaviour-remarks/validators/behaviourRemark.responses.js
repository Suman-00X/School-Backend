import { z } from "../../../../common/validation/zod.js";
import { named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { CATEGORY_POLARITIES, REMARK_KINDS, REMARK_SEVERITIES } from "../constants/behaviourRemark.constants.js";
import { behaviourCategories } from "../models/behaviourCategory.schema.js";
import { behaviourFollowUps, behaviourNotes } from "../models/behaviourFollowUp.schema.js";
import { behaviourRemarks } from "../models/behaviourRemark.schema.js";

/* What /api/v1/academics/behaviour-* and the family portal's behaviour pages answer (AUD-174) */

const BehaviourPerson = named(
  "BehaviourPerson",
  z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), role: z.string() })
);
const person = () => BehaviourPerson.nullable();

const byKind = z.object(Object.fromEntries(REMARK_KINDS.map(kind => [kind, z.number().int()])));
const Points = z.object({ net: z.number().int(), earned: z.number().int(), lost: z.number().int() });

export const BehaviourCategory = named(
  "BehaviourCategory",
  tableRow(behaviourCategories).extend({
    active: z.boolean(),
    /* Entries using it (in use: deactivate, don't remove) */
    inUse: z.number().int()
  })
);

/* A remark with its student, category and people */
const remarkFields = {
  student: z
    .object({
      id: wire.id(),
      admissionNumber: z.string(),
      studentCode: z.string(),
      user: z.object({ firstName: z.string(), lastName: z.string() })
    })
    .nullable(),
  category: tableRow(behaviourCategories)
    .pick({ id: true, key: true, label: true, polarity: true, deactivatedAt: true })
    .nullable(),
  recorder: person(),
  acknowledger: person()
};

/* The staff view (POST, PATCH; the list adds openFollowUps) */
export const BehaviourRemark = named(
  "BehaviourRemark",
  tableRow(behaviourRemarks).extend({
    ...remarkFields,
    /* The author, the principal or an admin */
    canEdit: z.boolean()
  })
);

export const BehaviourRemarkRow = named(
  "BehaviourRemarkRow",
  BehaviourRemark.extend({ openFollowUps: z.number().int() })
);

export const BehaviourFollowUp = named(
  "BehaviourFollowUp",
  tableRow(behaviourFollowUps).extend({
    assignee: person(),
    creator: person(),
    completer: person(),
    overdue: z.boolean(),
    canChange: z.boolean()
  })
);

/* GET /behaviour-follow-ups rows and follow-up writes: with the student and the remark */
export const BehaviourFollowUpRow = named(
  "BehaviourFollowUpRow",
  BehaviourFollowUp.extend({
    student: z
      .object({
        id: wire.id(),
        admissionNumber: z.string(),
        user: z.object({ firstName: z.string(), lastName: z.string() })
      })
      .nullable(),
    remark: tableRow(behaviourRemarks)
      .pick({
        id: true,
        kind: true,
        severity: true,
        occurredOn: true,
        sectionId: true,
        staffOnly: true,
        remark: true,
        recordedBy: true
      })
      .extend({ category: z.object({ id: wire.id(), label: z.string() }).nullable() })
      .nullable()
  })
);

export const BehaviourNote = named(
  "BehaviourNote",
  tableRow(behaviourNotes).extend({ writer: person(), canRemove: z.boolean() })
);

/* GET /behaviour-remarks/:remarkId: with its follow-ups and staff notes */
export const BehaviourRemarkDetail = named(
  "BehaviourRemarkDetail",
  BehaviourRemark.extend({ followUps: z.array(BehaviourFollowUp), notes: z.array(BehaviourNote) })
);

/* The family view: the remarks shared with the family, and their follow-ups without notes */
export const FamilyBehaviourRemark = named(
  "FamilyBehaviourRemark",
  tableRow(behaviourRemarks).extend({
    ...remarkFields,
    followUps: z.array(
      tableRow(behaviourFollowUps).pick({ id: true, actionType: true, dueDate: true, status: true, completedAt: true })
    )
  })
);

export const BehaviourSummary = named(
  "BehaviourSummary",
  z.object({
    counts: byKind,
    total: z.number().int(),
    unacknowledged: z.number().int(),
    lastOn: wire.date().nullable(),
    points: Points
  })
);

const trendFields = {
  from: wire.date(),
  to: wire.date(),
  totals: z.object({ counts: byKind, total: z.number().int(), points: Points }),
  monthly: z.array(
    z.object({
      /* "2026-07" */
      month: z.string(),
      counts: byKind,
      total: z.number().int(),
      earned: z.number().int(),
      lost: z.number().int(),
      net: z.number().int()
    })
  ),
  byCategory: z.array(
    z.object({
      categoryId: wire.id(),
      label: z.string(),
      polarity: z.enum(CATEGORY_POLARITIES),
      count: z.number().int(),
      appreciations: z.number().int(),
      notes: z.number().int(),
      concerns: z.number().int(),
      incidents: z.number().int(),
      earned: z.number().int(),
      lost: z.number().int(),
      net: z.number().int()
    })
  ),
  bySeverity: z.object(Object.fromEntries(REMARK_SEVERITIES.map(s => [s, z.number().int()])))
};

export const BehaviourTrends = named(
  "BehaviourTrends",
  z.object({
    scope: z.enum(["SCHOOL", "CLASS", "SECTION", "STUDENT"]),
    ...trendFields,
    /* Students whose concerns rose lately; null for one student */
    studentsToWatch: z
      .object({
        from: wire.date(),
        to: wire.date(),
        days: z.number().int(),
        students: z.array(
          z.object({
            studentId: wire.id(),
            name: z.string(),
            admissionNumber: z.string().nullable(),
            sectionId: wire.id(),
            sectionName: z.string().nullable(),
            recent: z.number().int(),
            previous: z.number().int(),
            change: z.number().int(),
            lastOn: wire.date()
          })
        )
      })
      .nullable()
  })
);

export const FamilyBehaviourTrends = named(
  "FamilyBehaviourTrends",
  z.object({ scope: z.literal("STUDENT"), ...trendFields })
);

export const BehaviourLeaderboard = named(
  "BehaviourLeaderboard",
  z.object({
    scope: z.enum(["CLASS", "SECTION"]),
    sectionIds: z.array(wire.id()),
    students: z.array(
      z.object({
        studentId: wire.id(),
        name: z.string(),
        admissionNumber: z.string().nullable(),
        rollNumber: z.string().nullable(),
        sectionId: wire.id(),
        sectionName: z.string().nullable(),
        net: z.number().int(),
        earned: z.number().int(),
        lost: z.number().int(),
        appreciations: z.number().int(),
        concerns: z.number().int(),
        incidents: z.number().int(),
        rank: z.number().int()
      })
    )
  })
);

export const behaviourResponses = {
  category: BehaviourCategory,
  categories: z.array(BehaviourCategory),
  remark: BehaviourRemark,
  remarks: z.array(BehaviourRemarkRow),
  detail: BehaviourRemarkDetail,
  followUp: BehaviourFollowUpRow,
  followUps: z.array(BehaviourFollowUpRow),
  assignees: z.array(BehaviourPerson),
  note: BehaviourNote,
  summary: BehaviourSummary,
  trends: BehaviourTrends,
  leaderboard: BehaviourLeaderboard,
  familyRemarks: z.array(FamilyBehaviourRemark),
  familyRemark: FamilyBehaviourRemark,
  /* The acknowledged remark, without its follow-ups */
  familyAcknowledged: FamilyBehaviourRemark.omit({ followUps: true }),
  familyTrends: FamilyBehaviourTrends,
  removed: z.null()
};
