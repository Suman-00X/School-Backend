import { created, ok, paginated } from "../../../../common/http/responses.js";
import { borrowers } from "../../shared/services/borrowers.service.js";
import { fineService } from "../services/fine.service.js";
import { loanService } from "../services/loan.service.js";
import { amountText } from "../../../../common/utils/format.util.js";

const book = loan => `${loan.book.title} (${loan.copy.accessionNumber})`;

const fineNote = loan => (loan.fineOutstanding > 0 ? `Fine due: ${amountText(loan.fineOutstanding)}` : "No fine due");

const issueMessage = loan =>
  `${book(loan)} issued to ${loan.borrower.name}. Due ${loan.dueDate}` +
  (loan.backdateReason ? ` (recorded late: issued on ${loan.issuedOn})` : "") +
  (loan.blockOverrideReason ? ` (block overridden: ${loan.blockOverrideReason})` : "");

const returnMessage = loan => {
  if (loan.status === "LOST") {
    return (
      `${book(loan)} recorded as lost. Fine due: ${amountText(loan.fineOutstanding)} ` +
      `(late ${amountText(loan.lateFine)} + replacement ${amountText(loan.lostCharge)})`
    );
  }
  const damaged = loan.returnCondition === "DAMAGED" ? " damaged" : "";
  return `${book(loan)} returned${damaged} by ${loan.borrower.name}. ${fineNote(loan)}`;
};

const foundMessage = loan => {
  const { reversed, credited, daysLost, refundDays } = loan.found;
  if (reversed > 0) {
    const credit = credited > 0 ? `; ${amountText(credited)} already paid is now library credit` : "";
    return `${book(loan)} found. Replacement charge of ${amountText(reversed)} reversed${credit}. ${fineNote(loan)}`;
  }
  return (
    `${book(loan)} found and back in circulation. It was lost ${daysLost} day(s) ago, more than the ` +
    `${refundDays} day(s) allowed, so the replacement charge stands. ${fineNote(loan)}`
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
    return ok(res, loan, returnMessage(loan));
  },

  recordFound: async (req, res) => {
    const loan = await loanService.recordFound(req.context, req.params.loanId, req.body);
    return ok(res, loan, foundMessage(loan));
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
    return created(
      res,
      payment,
      `Fine payment of ${amountText(payment.amount)} received. Receipt ${payment.receiptNumber}. ` +
        `Outstanding ${amountText(payment.loan.fineOutstanding)}`
    );
  },

  waiveFine: async (req, res) => {
    const waiver = await fineService.waiveFine(req.context, req.params.loanId, req.body);
    return created(
      res,
      waiver,
      `Fine of ${amountText(waiver.amount)} waived for ${waiver.loan.book.title}. ` +
        `Outstanding ${amountText(waiver.loan.fineOutstanding)}`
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
