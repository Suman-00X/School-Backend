import { z } from "../../../../common/validation/zod.js";
import { named, record, wire } from "../../../../common/openapi/responses.js";
import {
  BORROWER_ROLES,
  COPY_STATUSES,
  FINE_PAYMENT_METHODS,
  ITEM_TYPES,
  LOANABLE_ITEM_TYPES,
  LOAN_STATUSES,
  RETURN_CONDITIONS
} from "../../shared/constants/library.constants.js";

/* What /api/v1/library/loans, /borrowers, /my-loans and /my-fines answer (AUD-174) */

export const LibraryFinePayment = named(
  "LibraryFinePayment",
  record({
    loanId: wire.id(),
    amount: wire.money(),
    method: z.enum(FINE_PAYMENT_METHODS),
    receiptNumber: z.string(),
    paidAt: wire.dateTime(),
    /* UPI / card reference */
    reference: z.string().nullable(),
    receivedBy: wire.id().nullable()
  })
);

export const LibraryFineWaiver = named(
  "LibraryFineWaiver",
  record({
    loanId: wire.id(),
    amount: wire.money(),
    reason: z.string(),
    waivedBy: wire.id().nullable(),
    waivedAt: wire.dateTime()
  })
);

export const LibraryLoan = named(
  "LibraryLoan",
  record({
    copyId: wire.id(),
    bookId: wire.id(),
    borrowerUserId: wire.id(),
    /* Borrower category and item type at the time of issue */
    borrowerRole: z.enum(BORROWER_ROLES),
    itemType: z.enum(ITEM_TYPES),
    ruleId: wire.id().nullable(),
    /* Terms copied from the circulation rule at issue */
    loanDays: z.number().int(),
    maxRenewals: z.number().int(),
    finePerDay: wire.money(),
    fineGraceDays: z.number().int(),
    /* Most one late fine can reach; null: no cap */
    fineCap: wire.money().nullable(),
    issuedOn: wire.date(),
    dueDate: wire.date(),
    returnedOn: wire.date().nullable(),
    lostOn: wire.date().nullable(),
    /* A lost copy that came back */
    foundOn: wire.date().nullable(),
    status: z.enum(LOAN_STATUSES),
    returnCondition: z.enum(RETURN_CONDITIONS).nullable(),
    returnNotes: z.string().nullable(),
    renewalCount: z.number().int(),
    /* As of today while the book is out */
    lateFine: wire.money(),
    lostCharge: wire.money(),
    damageCharge: wire.money(),
    lostChargeReversed: wire.money(),
    finePaid: wire.money(),
    fineWaived: wire.money(),
    /* Part of finePaid moved to the borrower's library credit after a charge fell */
    fineCredited: wire.money(),
    fineOutstanding: wire.money(),
    backdateReason: z.string().nullable(),
    blockOverrideReason: z.string().nullable(),
    issuedBy: wire.id().nullable(),
    returnedTo: wire.id().nullable(),
    copy: z.object({
      id: wire.id(),
      accessionNumber: z.string(),
      barcode: z.string().nullable(),
      status: z.enum(COPY_STATUSES)
    }),
    book: z.object({ id: wire.id(), title: z.string(), authors: z.array(z.string()), isbn: z.string().nullable() }),
    borrower: z.object({
      id: wire.id(),
      firstName: z.string(),
      lastName: z.string(),
      role: z.string(),
      /* "Asha Rao" */
      name: z.string()
    }),
    /* Late + lost + damage charges */
    fineTotal: wire.money(),
    /* false while the book is out: the late fine still grows */
    fineIsFinal: z.boolean(),
    isOverdue: z.boolean(),
    daysOverdue: z.number().int()
  })
);

/* GET /library/loans/:loanId and every circulation action: the loan with its fine history */
export const LibraryLoanDetail = named(
  "LibraryLoanDetail",
  LibraryLoan.extend({
    payments: z.array(LibraryFinePayment),
    waivers: z.array(LibraryFineWaiver)
  })
);

/* POST /library/loans/:loanId/recovery: what finding a lost copy changed */
export const LibraryLoanRecovery = named(
  "LibraryLoanRecovery",
  LibraryLoanDetail.extend({
    found: z.object({
      /* Replacement charge reversed (0: found too late) */
      reversed: wire.money(),
      /* Already paid towards it, now library credit */
      credited: wire.money(),
      daysLost: z.number().int(),
      /* The policy's window for a reversal */
      refundDays: z.number().int()
    })
  })
);

export const LibraryBorrowerBlock = named(
  "LibraryBorrowerBlock",
  z.object({ reason: z.enum(["OVERDUE", "FINES"]), message: z.string() })
);

/* A borrower's library account (desk and self-service) */
export const LibraryAccount = named(
  "LibraryAccount",
  z.object({
    borrower: z.object({ id: wire.id(), name: z.string(), role: z.string(), status: z.string() }),
    openLoans: z.number().int(),
    overdueLoans: z.number().int(),
    /* Late fines as of today */
    finesOutstanding: wire.money(),
    credit: wire.money(),
    /* false: blocks lists why the policy refuses new loans */
    canBorrow: z.boolean(),
    blocks: z.array(LibraryBorrowerBlock),
    /* Item types the circulation rules refuse now (no rule, or a loan limit reached), with the
       message an issue would get; no override lifts these */
    refusals: z.array(z.object({ itemType: z.enum(LOANABLE_ITEM_TYPES), message: z.string() })),
    loansWithFines: z.array(
      z.object({
        loanId: wire.id(),
        title: z.string(),
        accessionNumber: z.string(),
        status: z.enum(LOAN_STATUSES),
        dueDate: wire.date(),
        lateFine: wire.money(),
        lostCharge: wire.money(),
        damageCharge: wire.money(),
        finePaid: wire.money(),
        fineWaived: wire.money(),
        fineOutstanding: wire.money()
      })
    ),
    payments: z.array(
      z.object({
        id: wire.id(),
        loanId: wire.id(),
        amount: wire.money(),
        method: z.enum(FINE_PAYMENT_METHODS),
        receiptNumber: z.string(),
        paidAt: wire.dateTime(),
        /* The book's title */
        title: z.string()
      })
    ),
    /* The credit ledger: + a charge fell after it was paid, - credit paid a fine */
    credits: z.array(
      record({
        borrowerUserId: wire.id(),
        amount: wire.money(),
        reason: z.string(),
        loanId: wire.id().nullable(),
        paymentId: wire.id().nullable(),
        createdBy: wire.id().nullable()
      })
    )
  })
);

/* GET /library/borrowers: the desk's borrower search */
export const LibraryBorrower = named(
  "LibraryBorrower",
  z.object({
    userId: wire.id(),
    name: z.string(),
    role: z.enum(BORROWER_ROLES),
    /* Students enrolled this year: "Class 1 A" */
    className: z.string().nullable(),
    admissionNumber: z.string().nullable()
  })
);

/* The self-service view (/library/my-loans, /library/my-fines; AR-CQF-1): a borrower or a
   parent sees the book, dates, terms and fines, not the librarian's notes and reasons or which
   staff member issued, took back, received or waived */
export const MyLibraryLoan = named(
  "MyLibraryLoan",
  LibraryLoan.omit({
    tenantId: true,
    isActive: true,
    updatedAt: true,
    borrowerRole: true,
    ruleId: true,
    returnNotes: true,
    backdateReason: true,
    blockOverrideReason: true,
    issuedBy: true,
    returnedTo: true
  }).extend({
    copy: z.object({ id: wire.id(), accessionNumber: z.string() }),
    borrower: z.object({ id: wire.id(), firstName: z.string(), lastName: z.string(), name: z.string() })
  })
);

/* POST /library/my-loans/:loanId/renewal: the loan with its fine payments and waivers */
export const MyLibraryLoanDetail = named(
  "MyLibraryLoanDetail",
  MyLibraryLoan.extend({
    payments: z.array(
      z.object({
        id: wire.id(),
        amount: wire.money(),
        method: z.enum(FINE_PAYMENT_METHODS),
        receiptNumber: z.string(),
        paidAt: wire.dateTime(),
        reference: z.string().nullable()
      })
    ),
    waivers: z.array(z.object({ id: wire.id(), amount: wire.money(), reason: z.string(), waivedAt: wire.dateTime() }))
  })
);

export const MyLibraryAccount = named(
  "MyLibraryAccount",
  LibraryAccount.extend({
    credits: z.array(
      z.object({
        id: wire.id(),
        createdAt: wire.dateTime(),
        amount: wire.money(),
        reason: z.string(),
        loanId: wire.id().nullable(),
        paymentId: wire.id().nullable()
      })
    )
  })
);

export const loanResponses = {
  one: LibraryLoanDetail,
  many: z.array(LibraryLoan),
  recovery: LibraryLoanRecovery,
  payment: named("LibraryFinePaymentResult", LibraryFinePayment.extend({ loan: LibraryLoanDetail })),
  waiver: named("LibraryFineWaiverResult", LibraryFineWaiver.extend({ loan: LibraryLoanDetail })),
  account: LibraryAccount,
  accounts: z.array(LibraryAccount),
  borrowers: z.array(LibraryBorrower),
  myLoans: z.array(MyLibraryLoan),
  myLoan: MyLibraryLoanDetail,
  myAccounts: z.array(MyLibraryAccount)
};
