import { desc, eq } from "drizzle-orm";
import { sum, toMinor } from "../../../../common/money/money.js";
import { schoolFormat, tenantToday } from "../../../../common/tenancy/tenant.service.js";
import { daysBetween } from "../../../../common/utils/date.util.js";
import { circulationRuleService } from "../../circulation-rules/index.js";
import { libraryPolicyService } from "../../policy/index.js";
import { BORROWER_ROLES, LOANABLE_ITEM_TYPES } from "../../shared/constants/library.constants.js";
import { borrowers } from "../../shared/services/borrowers.service.js";
import { libraryCreditEntries } from "../models/loan.schema.js";
import { creditRepository, finePaymentRepository, loanRepository } from "../repositories/loan.repository.js";
import { loanView } from "./loanView.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* A borrower's standing: what is out, what is overdue, what is owed (late fines
   as of today), library credit, and whether the policy blocks new loans */
const standingOf = async (ctx, userId, { dbc, today, policy }) => {
  const loans = await loanRepository.findStanding(ctx.tenantId, userId, { dbc });
  const accrue = await loanView.accrualFor(ctx, loans, today, { policy, dbc });
  const live = loans.map(accrue);
  const open = live.filter(loan => loan.status === "ISSUED");
  return {
    loans: live,
    open,
    overdue: open.filter(loan => loan.dueDate < today),
    finesOutstanding: sum(live.map(loan => loan.fineOutstanding)),
    credit: await creditRepository.balanceOf(ctx.tenantId, userId, { dbc })
  };
};

/* format: the school's (amounts and dates as it writes them, D-90) */
const blocksOf = (name, standing, policy, today, format) => {
  const blocks = [];
  if (policy.blockOnOverdue && standing.overdue.length) {
    const [first] = standing.overdue;
    const others = standing.overdue.length - 1;
    blocks.push({
      reason: "OVERDUE",
      message:
        `${name} has ${plural(standing.overdue.length, "overdue item")} (${first.book.title}, due ${format.date(first.dueDate)}, ` +
        `${plural(daysBetween(first.dueDate, today), "day")} late${others ? `, and ${others} more` : ""}); return them first`
    });
  }
  const threshold = policy.fineBlockThreshold;
  if (policy.blockOnFines && threshold !== null && toMinor(standing.finesOutstanding) > toMinor(threshold)) {
    blocks.push({
      reason: "FINES",
      message:
        `${name} owes ${format.money(standing.finesOutstanding)} in library fines, ` +
        `above the limit of ${format.money(threshold)}; collect a payment first`
    });
  }
  return blocks;
};

/* Why a new loan of this item type would be refused outright, whatever the override: no
   circulation rule covers the borrower, or a loan limit (the type's, or the overall one) is
   reached. null: the rules allow it. `rules` is circulationRuleService.resolve's answer. */
const ruleRefusal = async (ctx, borrower, { rule, overall }, itemType, { dbc } = {}) => {
  if (!rule) {
    return `No circulation rule covers ${borrower.name} borrowing ${itemType.toLowerCase()} items; add one under circulation rules`;
  }
  for (const limitRule of [rule, overall].filter(Boolean)) {
    const active = await loanRepository.countOpenForBorrower(ctx.tenantId, borrower.id, limitRule.itemType, { dbc });
    if (active >= limitRule.maxLoans) {
      const appliesTo = await circulationRuleService.describe(ctx, limitRule);
      return `${borrower.name} already has ${plural(active, "item")} on loan; the limit for ${appliesTo} is ${limitRule.maxLoans}`;
    }
  }
  return null;
};

/* For the desk, before anything is scanned: each lendable item type the rules would refuse
   this borrower now, with the issue's own message (U19). An account that cannot borrow at
   all (not active, or a parent) has none: its status says so. */
const refusalsOf = async (ctx, borrower) => {
  if (borrower.status !== "ACTIVE" || !BORROWER_ROLES.includes(borrower.role)) return [];
  const circulating = await borrowers.forCirculation(ctx, borrower.id);
  const refusals = await Promise.all(
    LOANABLE_ITEM_TYPES.map(async itemType => {
      const rules = await circulationRuleService.resolve(ctx, circulating, itemType);
      const message = await ruleRefusal(ctx, circulating, rules, itemType);
      return message && { itemType, message };
    })
  );
  return refusals.filter(Boolean);
};

export const loanStanding = {
  ruleRefusal,

  /* For issue (inside its transaction, with the borrower locked) -> [{ reason, message }] */
  blocks: async (ctx, borrower, { dbc, today, policy }) =>
    blocksOf(
      borrower.name,
      await standingOf(ctx, borrower.id, { dbc, today, policy }),
      policy,
      today,
      await schoolFormat(ctx.tenantId)
    ),

  /* A borrower's library account, for the desk and for self-service */
  account: async (ctx, userId) => {
    const [today, policy, borrower] = await Promise.all([
      tenantToday(ctx.tenantId),
      libraryPolicyService.get(ctx),
      borrowers.describe(ctx, userId)
    ]);
    const standing = await standingOf(ctx, userId, { today, policy });
    const blocks = blocksOf(borrower.name, standing, policy, today, await schoolFormat(ctx.tenantId));
    const [payments, credits, refusals] = await Promise.all([
      finePaymentRepository.findForBorrower(ctx.tenantId, userId),
      creditRepository.findMany(ctx.tenantId, {
        conditions: [eq(libraryCreditEntries.borrowerUserId, userId)],
        orderBy: desc(libraryCreditEntries.createdAt)
      }),
      refusalsOf(ctx, borrower)
    ]);
    return {
      borrower,
      openLoans: standing.open.length,
      overdueLoans: standing.overdue.length,
      finesOutstanding: standing.finesOutstanding,
      credit: standing.credit,
      canBorrow: blocks.length === 0,
      blocks,
      refusals,
      loansWithFines: standing.loans
        .filter(loan => toMinor(loan.fineOutstanding) > 0)
        .map(loan => ({
          loanId: loan.id,
          title: loan.book.title,
          accessionNumber: loan.copy.accessionNumber,
          status: loan.status,
          dueDate: loan.dueDate,
          lateFine: loan.lateFine,
          lostCharge: loan.lostCharge,
          damageCharge: loan.damageCharge,
          finePaid: loan.finePaid,
          fineWaived: loan.fineWaived,
          fineOutstanding: loan.fineOutstanding
        })),
      payments,
      credits
    };
  }
};
