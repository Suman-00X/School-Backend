import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from "drizzle-orm/pg-core";
import { baseColumns } from "../../../../common/database/columns.js";
import { users } from "../../../users/accounts/models/index.js";
import { students } from "../../../users/students/models/index.js";
import { helpdeskCategories } from "../../categories/models/category.schema.js";
import {
  RAISER_GROUPS,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TYPES
} from "../../shared/constants/helpdesk.constants.js";

export const helpdeskTicketType = pgEnum("helpdesk_ticket_type", TICKET_TYPES);
export const helpdeskTicketPriority = pgEnum("helpdesk_ticket_priority", TICKET_PRIORITIES);
export const helpdeskTicketStatus = pgEnum("helpdesk_ticket_status", TICKET_STATUSES);
export const helpdeskRaiserGroup = pgEnum("helpdesk_raiser_group", RAISER_GROUPS);

/* A query, request, complaint, grievance or suggestion raised by anyone signed in, worked by
   its category's handlers. Not tied to an academic year. HD-0001 numbers run per school.
   Anonymous (AUD-141): raised_by is null; the raiser follows the ticket with a follow-up token
   only they hold (reporter_token_hash is its SHA-256), so the row does not say who raised it.
   Anonymous tickets raised before migration 0082 keep raised_by until the raiser's next visit
   to their tickets hands them a token (ticket.service.js listOwn). Never shown to handlers or
   admins, in any response or notification.
   SLA disabled (D-89): the due-time, first-response and on-hold columns are kept (nullable)
   but no longer written or read; see shared/utils/sla.util.js to bring them back. */
export const helpdeskTickets = pgTable(
  "helpdesk_tickets",
  {
    ...baseColumns(),
    ticketNumber: text("ticket_number").notNull(),
    type: helpdeskTicketType("type").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => helpdeskCategories.id),
    subject: text("subject").notNull(),
    description: text("description").notNull(),
    priority: helpdeskTicketPriority("priority").notNull().default("MEDIUM"),
    status: helpdeskTicketStatus("status").notNull().default("OPEN"),
    /* null on anonymous tickets (AUD-141) */
    raisedBy: uuid("raised_by").references(() => users.id),
    /* Anonymous: SHA-256 (hex) of the raiser's follow-up token; the token itself is never stored */
    reporterTokenHash: text("reporter_token_hash"),
    /* The raiser's group when raising (reports; hidden on anonymous tickets) */
    raiserGroup: helpdeskRaiserGroup("raiser_group").notNull(),
    isAnonymous: boolean("is_anonymous").notNull().default(false),
    /* The student it is about (a parent's own child; a student is their own) */
    studentId: uuid("student_id").references(() => students.id),
    assigneeId: uuid("assignee_id").references(() => users.id),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    /* SLA disabled (D-89): kept, unused. Were NOT NULL: due times from the category's hours */
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }),
    resolutionDueAt: timestamp("resolution_due_at", { withTimezone: true }),
    /* SLA disabled (D-89): kept, unused. The first public reply (or resolution) by a handler */
    firstRespondedAt: timestamp("first_responded_at", { withTimezone: true }),
    /* SLA disabled (D-89): kept, unused. When ON_HOLD paused the clock */
    onHoldSince: timestamp("on_hold_since", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id),
    resolutionNote: text("resolution_note"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /* null with closed_at: closed automatically after the reopen window */
    closedBy: uuid("closed_by").references(() => users.id),
    reopenCount: integer("reopen_count").notNull().default(0),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /* The raiser's satisfaction, 1-5, after it was resolved or closed */
    rating: integer("rating"),
    ratingComment: text("rating_comment"),
    ratedAt: timestamp("rated_at", { withTimezone: true }),
    /* Last reply or change: the queue's "updated" column */
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow()
  },
  t => [
    uniqueIndex("helpdesk_tickets_tenant_number_uq").on(t.tenantId, t.ticketNumber),
    index("helpdesk_tickets_raiser_idx").on(t.tenantId, t.raisedBy, t.createdAt),
    index("helpdesk_tickets_category_idx").on(t.tenantId, t.categoryId, t.status),
    index("helpdesk_tickets_assignee_idx").on(t.tenantId, t.assigneeId, t.status),
    index("helpdesk_tickets_resolved_idx").on(t.tenantId, t.status, t.resolvedAt),
    /* Reports by the day raised (AUD-086) */
    index("helpdesk_tickets_created_idx").on(t.tenantId, t.createdAt),
    uniqueIndex("helpdesk_tickets_reporter_token_uq")
      .on(t.reporterTokenHash)
      .where(sql`${t.reporterTokenHash} IS NOT NULL`),
    check("helpdesk_tickets_rating_chk", sql`${t.rating} IS NULL OR ${t.rating} BETWEEN 1 AND 5`),
    check(
      "helpdesk_tickets_resolution_chk",
      sql`${t.status} <> 'RESOLVED' OR (${t.resolvedAt} IS NOT NULL AND ${t.resolutionNote} IS NOT NULL)`
    ),
    check("helpdesk_tickets_anonymous_student_chk", sql`NOT ${t.isAnonymous} OR ${t.studentId} IS NULL`),
    /* Someone can follow it: its raiser, or (anonymous) the holder of the follow-up token */
    check(
      "helpdesk_tickets_raiser_chk",
      sql`${t.raisedBy} IS NOT NULL OR (${t.isAnonymous} AND ${t.reporterTokenHash} IS NOT NULL)`
    ),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("helpdesk_tickets_student_idx").on(t.studentId)
  ]
);

/* The conversation: public replies (raiser <-> handlers) and internal notes (handlers only,
   never returned to the raiser). by_raiser: written by the raiser; author_id is null when the
   ticket is anonymous (AUD-141). */
export const helpdeskTicketMessages = pgTable(
  "helpdesk_ticket_messages",
  {
    ...baseColumns(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => helpdeskTickets.id),
    /* null: the raiser of an anonymous ticket */
    authorId: uuid("author_id").references(() => users.id),
    byRaiser: boolean("by_raiser").notNull().default(false),
    isInternal: boolean("is_internal").notNull().default(false),
    body: text("body").notNull()
  },
  t => [
    index("helpdesk_ticket_messages_ticket_idx").on(t.tenantId, t.ticketId, t.createdAt),
    check("helpdesk_ticket_messages_internal_chk", sql`NOT (${t.byRaiser} AND ${t.isInternal})`),
    check("helpdesk_ticket_messages_author_chk", sql`${t.authorId} IS NOT NULL OR ${t.byRaiser}`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("helpdesk_ticket_messages_author_idx").on(t.authorId)
  ]
);

/* The activity timeline: created, assigned, status changes, transfers, priority, rating…
   is_public: shown to the raiser too. actor_id null: the system (auto-close). */
export const helpdeskTicketEvents = pgTable(
  "helpdesk_ticket_events",
  {
    ...baseColumns(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => helpdeskTickets.id),
    kind: text("kind").notNull(),
    actorId: uuid("actor_id").references(() => users.id),
    byRaiser: boolean("by_raiser").notNull().default(false),
    isPublic: boolean("is_public").notNull().default(false),
    /* { from, to, note, ... } per kind */
    details: jsonb("details").notNull().default({})
  },
  t => [index("helpdesk_ticket_events_ticket_idx").on(t.tenantId, t.ticketId, t.createdAt)]
);

export const helpdeskTicketsRelations = relations(helpdeskTickets, ({ one }) => ({
  category: one(helpdeskCategories, { fields: [helpdeskTickets.categoryId], references: [helpdeskCategories.id] }),
  student: one(students, { fields: [helpdeskTickets.studentId], references: [students.id] }),
  raiser: one(users, { fields: [helpdeskTickets.raisedBy], references: [users.id], relationName: "helpdeskRaiser" }),
  assignee: one(users, {
    fields: [helpdeskTickets.assigneeId],
    references: [users.id],
    relationName: "helpdeskAssignee"
  }),
  resolver: one(users, {
    fields: [helpdeskTickets.resolvedBy],
    references: [users.id],
    relationName: "helpdeskResolver"
  })
}));

export const helpdeskTicketMessagesRelations = relations(helpdeskTicketMessages, ({ one }) => ({
  ticket: one(helpdeskTickets, { fields: [helpdeskTicketMessages.ticketId], references: [helpdeskTickets.id] }),
  author: one(users, {
    fields: [helpdeskTicketMessages.authorId],
    references: [users.id],
    relationName: "helpdeskMessageAuthor"
  })
}));

export const helpdeskTicketEventsRelations = relations(helpdeskTicketEvents, ({ one }) => ({
  ticket: one(helpdeskTickets, { fields: [helpdeskTicketEvents.ticketId], references: [helpdeskTickets.id] }),
  actor: one(users, {
    fields: [helpdeskTicketEvents.actorId],
    references: [users.id],
    relationName: "helpdeskEventActor"
  })
}));
