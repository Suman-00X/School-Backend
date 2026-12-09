import { created, ok, paginated } from "../../../../common/http/responses.js";
import { borrowers } from "../../shared/services/borrowers.service.js";
import { fineService } from "../services/fine.service.js";
import { loanService } from "../services/loan.service.js";
import { schoolFormat } from "../../../../common/tenancy/tenant.service.js";
import { plural } from "../../../../common/utils/format.util.js";

/* Amounts in messages as the school writes them, "₹36.00" (D-90) */
const moneyOf = async req => (await schoolFormat(req.context.tenantId)).money;

const book = loan => `${loan.book.title} (${loan.copy.accessionNumber})`;

const fineNote = (loan, money) =>
  loan.fineOutstanding > 0 ? `Fine due: ${money(loan.fineOutstanding)}` : "No fine due";

const issueMessage = loan =>
  `${book(loan)} issued to ${loan.borrower.name}. Due ${loan.dueDate}` +
  (loan.backdateReason ? ` (recorded late: issued on ${loan.issuedOn})` : "") +
  (loan.blockOverrideReason ? ` (block overridden: ${loan.blockOverrideReason})` : "");

const returnMessage = (loan, money) => {
  if (loan.status === "LOST") {
    return (
      `${book(loan)} recorded as lost. Fine due: ${money(loan.fineOutstanding)} ` +
      `(late ${money(loan.lateFine)} + replacement ${money(loan.lostCharge)})`
    );
  }
  const damaged = loan.returnCondition === "DAMAGED" ? " damaged" : "";
  return `${book(loan)} returned${damaged} by ${loan.borrower.name}. ${fineNote(loan, money)}`;
};

const foundMessage = (loan, money) => {
  const { reversed, credited, daysLost, refundDays } = loan.found;
  if (reversed > 0) {
    const credit = credited > 0 ? `; ${money(credited)} already paid is now library credit` : "";
    return `${book(loan)} found. Replacement charge of ${money(reversed)} reversed${credit}. ${fineNote(loan, money)}`;
  }
  return (
    `${book(loan)} found and back in circulation. It was lost ${plural(daysLost, "day")} ago, more than the ` +
    `${plural(refundDays, "day")} allowed, so the replacement charge stands. ${fineNote(loan, money)}`
  );
};

export const loanController = {
  issue: async (req, res) => {
    const loan = await loanService.issue(req.context, req.body);
    return created(res, loan, issueMessage(loan));
  },

  list: async (req, res) =>
    paginated(res, await loanService.list(req.context, req.query), "Loans retrieved successfully"),

  myLoans: async (req, res) =>
    paginated(res, await loanService.myLoans(req.context, req.query), "Loans retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await loanService.getById(req.context, req.params.loanId), "Loan retrieved successfully"),

  returnLoan: async (req, res) => {
    const loan = await loanService.returnLoan(req.context, req.params.loanId, req.body);
    return ok(res, loan, returnMessage(loan, await moneyOf(req)));
  },

  recordFound: async (req, res) => {
    const loan = await loanService.recordFound(req.context, req.params.loanId, req.body);
    return ok(res, loan, foundMessage(loan, await moneyOf(req)));
  },

  renew: async (req, res) => {
    const loan = await loanService.renew(req.context, req.params.loanId);
    return ok(res, loan, `Loan renewed. Due ${loan.dueDate} (renewal ${loan.renewalCount})`);
  },

  renewMine: async (req, res) => {
    const loan = await loanService.renewMine(req.context, req.params.loanId);
    return ok(res, loan, `${book(loan)} renewed. Due ${loan.dueDate} (renewal ${loan.renewalCount})`);
  },

  payFine: async (req, res) => {
    const payment = await fineService.payFine(req.context, req.params.loanId, req.body);
    const money = await moneyOf(req);
    return created(
      res,
      payment,
      `Fine payment of ${money(payment.amount)} received. Receipt ${payment.receiptNumber}. ` +
        `Outstanding ${money(payment.loan.fineOutstanding)}`
    );
  },

  waiveFine: async (req, res) => {
    const waiver = await fineService.waiveFine(req.context, req.params.loanId, req.body);
    const money = await moneyOf(req);
    return created(
      res,
      waiver,
      `Fine of ${money(waiver.amount)} waived for ${waiver.loan.book.title}. ` +
        `Outstanding ${money(waiver.loan.fineOutstanding)}`
    );
  },

  account: async (req, res) => {
    const account = await fineService.account(req.context, req.params.userId);
    return ok(res, account, `Library account of ${account.borrower.name}`);
  },

  borrowers: async (req, res) =>
    paginated(res, await borrowers.search(req.context, req.query), "Borrowers retrieved successfully"),

  myFines: async (req, res) =>
    ok(res, await fineService.myAccounts(req.context, req.query), "Library accounts retrieved successfully")
};
