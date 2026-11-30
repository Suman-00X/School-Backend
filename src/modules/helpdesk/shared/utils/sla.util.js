/* SLA disabled (D-89): the school asked for no SLA for now. Kept here, unused, so it can be
   revived: put the exports back, restore the commented calls (search "SLA disabled") and
   the NOT NULL on the due-time columns.

import { RUNNING_STATUSES } from "../constants/helpdesk.constants.js";
import { addHours } from "./time.util.js";

// Due times of a new (or reopened) ticket, from its category's hours (calendar hours)
export const dueTimes = (category, from = new Date()) => ({
  firstResponseDueAt: addHours(from, category.firstResponseHours),
  resolutionDueAt: addHours(from, category.resolutionHours)
});

// Where a ticket stands against its SLA now. ON_HOLD pauses the clock (the due times move
// on by the time spent waiting when the ticket leaves hold), so it is never overdue.
export const slaOf = (ticket, now = new Date()) => {
  const running = RUNNING_STATUSES.includes(ticket.status);
  const firstResponseOverdue = running && !ticket.firstRespondedAt && new Date(ticket.firstResponseDueAt) < now;
  const resolutionOverdue = running && new Date(ticket.resolutionDueAt) < now;
  return {
    firstResponseOverdue,
    resolutionOverdue,
    overdue: firstResponseOverdue || resolutionOverdue,
    paused: ticket.status === "ON_HOLD",
    // Answered or resolved after the due time (stays true once it happened)
    firstResponseBreached: Boolean(
      ticket.firstRespondedAt && new Date(ticket.firstRespondedAt) > new Date(ticket.firstResponseDueAt)
    ),
    resolutionBreached: Boolean(ticket.resolvedAt && new Date(ticket.resolvedAt) > new Date(ticket.resolutionDueAt))
  };
};

// Leaving ON_HOLD: the due times move on by the time spent on hold
export const resumedDueTimes = (ticket, now = new Date()) => {
  if (!ticket.onHoldSince) return {};
  const held = now.getTime() - new Date(ticket.onHoldSince).getTime();
  return {
    onHoldSince: null,
    resolutionDueAt: new Date(new Date(ticket.resolutionDueAt).getTime() + held),
    ...(!ticket.firstRespondedAt && {
      firstResponseDueAt: new Date(new Date(ticket.firstResponseDueAt).getTime() + held)
    })
  };
};
*/
