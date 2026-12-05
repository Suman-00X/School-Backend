import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { loanController as controller } from "../controllers/loan.controller.js";
import { LOAN_PERMISSIONS as can } from "../permissions/loan.permissions.js";
import { loanValidators as rules } from "../validators/loan.validator.js";
import { loanResponses as out } from "../validators/loan.responses.js";

/* /api/v1/library/loans: circulation */
export const loanRoutes = createRouter();

loanRoutes.post("/", authorize(can.circulate), validate(rules.issue), responds(out.one), controller.issue);
loanRoutes.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
loanRoutes.get("/:loanId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
loanRoutes.post(
  "/:loanId/return",
  authorize(can.circulate),
  validate(rules.returnLoan),
  responds(out.one, { status: 200 }),
  controller.returnLoan
);
/* A lost copy came back (lost-and-found) */
loanRoutes.post(
  "/:loanId/recovery",
  authorize(can.circulate),
  validate(rules.recordFound),
  responds(out.recovery, { status: 200 }),
  controller.recordFound
);
loanRoutes.post(
  "/:loanId/renewal",
  authorize(can.circulate),
  validate(rules.renew),
  responds(out.one, { status: 200 }),
  controller.renew
);
loanRoutes.post(
  "/:loanId/fine-payment",
  authorize(can.circulate),
  validate(rules.payFine),
  responds(out.payment),
  controller.payFine
);
loanRoutes.post(
  "/:loanId/fine-waiver",
  authorize(can.waiveFine),
  validate(rules.waiveFine),
  responds(out.waiver),
  controller.waiveFine
);

/* /api/v1/library/borrowers: the desk's borrower search; /:userId/account: loans out, fines, credit and blocks */
export const borrowerRoutes = createRouter();

borrowerRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.borrowers),
  responds(out.borrowers, { page: true }),
  controller.borrowers
);
borrowerRoutes.get(
  "/:userId/account",
  authorize(can.read),
  validate(rules.account),
  responds(out.account),
  controller.account
);

/* /api/v1/library/my-loans: the signed-in person's loans and history (a parent: their children's) */
export const myLoanRoutes = createRouter();

myLoanRoutes.get(
  "/",
  authorize(can.readOwn),
  validate(rules.myLoans),
  responds(out.myLoans, { page: true }),
  controller.myLoans
);
/* Renew your own loan (a parent: a child's), on the same terms as at the desk */
myLoanRoutes.post(
  "/:loanId/renewal",
  authorize(can.renewOwn),
  validate(rules.renewMine),
  responds(out.myLoan, { status: 200 }),
  controller.renewMine
);

/* /api/v1/library/my-fines: the signed-in person's library account (a parent: each child's) */
export const myFineRoutes = createRouter();

myFineRoutes.get("/", authorize(can.readOwn), validate(rules.myFines), responds(out.myAccounts), controller.myFines);
