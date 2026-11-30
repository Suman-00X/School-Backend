import { z } from "../../../../common/validation/zod.js";
import {
  date,
  id,
  idParams,
  listQuery,
  name,
  optionalText,
  patchBody,
  text
} from "../../../../common/validation/schemas.js";
import {
  CATEGORY_POLARITIES,
  FOLLOW_UP_STATUSES,
  MAX_POINTS,
  REMARK_KINDS,
  REMARK_SEVERITIES
} from "../constants/behaviourRemark.constants.js";

const flag = () =>
  z
    .enum(["true", "false"])
    .transform(v => v === "true")
    .optional();

const points = () => z.number().int().min(-MAX_POINTS).max(MAX_POINTS);

const fields = z.object({
  studentId: id(),
  occurredOn: date(),
  kind: z.enum(REMARK_KINDS),
  /* Concerns and incidents only */
  severity: z.enum(REMARK_SEVERITIES).nullable().optional(),
  categoryId: id(),
  /* Default: the category's points, earned or lost by kind */
  points: points().optional(),
  staffOnly: z.boolean().optional(),
  remark: text(2000),
  actionTaken: optionalText(1000)
});

const params = idParams("remarkId");

/* Filters shared by the staff list and the portal */
export const remarkFilters = {
  kind: z.enum(REMARK_KINDS).optional(),
  severity: z.enum(REMARK_SEVERITIES).optional(),
  categoryId: id().optional(),
  from: date().optional(),
  to: date().optional(),
  unacknowledged: flag()
};

/* from..to inside the year (default: the whole year) */
export const trendRange = { from: date().optional(), to: date().optional() };

const category = z.object({
  label: name(60),
  description: optionalText(300),
  polarity: z.enum(CATEGORY_POLARITIES).default("NEUTRAL"),
  defaultPoints: z.number().int().min(0).max(MAX_POINTS).default(0),
  sortOrder: z.number().int().min(0).max(100000).optional()
});

const followUp = z.object({
  actionType: text(60),
  note: optionalText(1000),
  /* Default: the caller */
  assignedTo: id().optional(),
  dueDate: date().nullable().optional(),
  sharedWithFamily: z.boolean().optional()
});

const oneScope = query => [query.classId, query.sectionId, query.studentId].filter(Boolean).length <= 1;

export const behaviourRemarkValidators = {
  create: { body: fields },
  list: {
    query: listQuery({ studentId: id().optional(), sectionId: id().optional(), staffOnly: flag(), ...remarkFilters })
  },
  summary: { params: idParams("studentId") },
  getById: { params },
  update: {
    params,
    /* actionTaken: "" clears it */
    body: patchBody(fields.omit({ studentId: true }).extend({ actionTaken: z.string().trim().max(1000) }))
  },
  trends: {
    query: z
      .object({ classId: id().optional(), sectionId: id().optional(), studentId: id().optional(), ...trendRange })
      .refine(oneScope, { message: "give at most one of classId, sectionId and studentId" })
  },
  leaderboard: {
    query: z
      .object({ classId: id().optional(), sectionId: id().optional() })
      .refine(q => Boolean(q.classId) !== Boolean(q.sectionId), { message: "give either classId or sectionId" })
  },
  addNote: { params, body: z.object({ body: text(2000) }) },
  removeNote: { params: idParams("remarkId", "noteId") },
  addFollowUp: { params, body: followUp }
};

export const behaviourCategoryValidators = {
  list: { query: z.object({ includeInactive: flag() }) },
  create: { body: category },
  update: {
    params: idParams("categoryId"),
    /* description: "" clears it; active: false deactivates, true brings it back */
    body: patchBody(
      category.extend({
        polarity: z.enum(CATEGORY_POLARITIES),
        defaultPoints: z.number().int().min(0).max(MAX_POINTS),
        description: z.string().trim().max(300),
        active: z.boolean()
      })
    )
  },
  /* Every category in its new order */
  reorder: {
    body: z.object({
      categoryIds: z
        .array(id())
        .min(1)
        .max(200)
        .refine(ids => new Set(ids).size === ids.length, { message: "must not repeat a category" })
    })
  },
  remove: { params: idParams("categoryId") }
};

export const behaviourFollowUpValidators = {
  list: {
    query: listQuery({
      /* mine=true: assigned to the caller */
      mine: flag(),
      assignedTo: id().optional(),
      status: z.enum(FOLLOW_UP_STATUSES).optional(),
      overdue: flag(),
      studentId: id().optional(),
      remarkId: id().optional()
    })
  },
  update: {
    params: idParams("followUpId"),
    /* note / outcome: "" clears it */
    body: patchBody(
      followUp.extend({
        assignedTo: id(),
        note: z.string().trim().max(1000),
        sharedWithFamily: z.boolean(),
        status: z.enum(FOLLOW_UP_STATUSES),
        outcome: z.string().trim().max(2000)
      })
    )
  }
};
