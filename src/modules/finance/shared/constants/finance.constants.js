/* Enum values used by the finance module's tables and validators (single source) */
export const CONCESSION_TYPES = ["PERCENT", "FIXED"];
/* Why a concession is given (reports group by it) */
export const CONCESSION_CATEGORIES = ["SIBLING", "STAFF_WARD", "MERIT", "SCHOLARSHIP", "FINANCIAL_AID", "OTHER"];
/* FIXED: the slab's amount is the fee. PER_DAY: the amount is added for each day in the slab */
export const LATE_FEE_CHARGE_TYPES = ["FIXED", "PER_DAY"];
/* CARRIED_FORWARD: its unpaid balance moved into a later year's arrears invoice (AUD-032); it
   owes nothing here any more and takes no payment, late fee or cancellation */
export const INVOICE_STATUSES = ["ISSUED", "PARTIALLY_PAID", "PAID", "CANCELLED", "CARRIED_FORWARD"];
/* What an invoice bills (AUD-031, AUD-032): STRUCTURE one installment of a fee structure (the
   only kind before); AD_HOC charges for one student (admission fee, uniform, a fine);
   OPENING_BALANCE what a student owed when the school moved in (credited to opening balance
   equity); ARREARS last year's unpaid invoices carried into this year */
export const INVOICE_KINDS = ["STRUCTURE", "AD_HOC", "OPENING_BALANCE", "ARREARS"];
/* FEE: a fee head's charge (fee income); OPENING_BALANCE: dues brought in from the old system;
   PREVIOUS_DUES: an earlier invoice's unpaid balance (carried_from_invoice_id) */
export const INVOICE_LINE_TYPES = ["FEE", "OPENING_BALANCE", "PREVIOUS_DUES"];
/* CLASS: annual amounts per fee head for a class (or every class), split by installment plan.
   TRANSPORT / HOSTEL: each installment bills the months it covers at the monthly fee of the
   student's stop (or its fee slab) or hostel room, from their assignments and allocations (AUD-032) */
export const FEE_STRUCTURE_KINDS = ["CLASS", "TRANSPORT", "HOSTEL"];
/* A month a student used transport or a hostel bed for only part of:
   FULL_MONTH charges it in full, HALF_MONTH charges half for 15 days or fewer (else in full),
   DAILY charges the days used, NO_CHARGE leaves it free */
export const PRORATA_RULES = ["FULL_MONTH", "HALF_MONTH", "DAILY", "NO_CHARGE"];
/* Invoices that still expect money */
export const OPEN_INVOICE_STATUSES = ["ISSUED", "PARTIALLY_PAID"];
/* A bulk invoice generation (AUD-021): QUEUED for the background job, RUNNING batch by
   batch, then COMPLETED or FAILED (a failed run can be generated again: what it issued stays
   issued and is skipped) */
export const INVOICE_RUN_STATUSES = ["QUEUED", "RUNNING", "COMPLETED", "FAILED"];
export const PAYMENT_METHODS = ["CASH", "CHEQUE", "UPI", "CARD", "BANK_TRANSFER", "ONLINE"];
/* In words, as the app writes them (exports, P6) */
export const PAYMENT_METHOD_LABELS = Object.freeze({
  CASH: "Cash",
  CHEQUE: "Cheque",
  UPI: "UPI",
  CARD: "Card",
  BANK_TRANSFER: "Bank transfer",
  ONLINE: "Online"
});
export const OFFLINE_PAYMENT_METHODS = ["CASH", "CHEQUE", "UPI", "CARD", "BANK_TRANSFER"];
/* VOIDED: a counter payment recorded by mistake (never received), reversed by an
   administrator with a reason; its receipt number stays, marked VOID.
   EXPIRED: an online order nobody paid (a capture reported later still settles it). */
export const PAYMENT_STATUSES = ["PENDING", "SUCCEEDED", "FAILED", "VOIDED", "EXPIRED"];
/* Student credit ledger: money kept from an overpayment, used on an invoice, paid back,
   or put back because a gateway refund failed */
export const CREDIT_ENTRY_TYPES = ["OVERPAYMENT", "APPLIED", "REFUNDED", "REFUND_REVERSED"];
/* Refunds: ORIGINAL = back through the gateway to the payer's card/UPI/bank */
export const REFUND_METHODS = ["ORIGINAL", "CASH", "CHEQUE", "UPI", "BANK_TRANSFER"];
/* REQUESTED: waiting for an administrator (no money has moved); REJECTED: declined.
   Approval executes it: PROCESSED, or PENDING while the gateway completes it.
   SUBMITTING: approved, a refund through the gateway whose answer is not recorded yet (the
   books do not show it until the gateway accepts it; asked again with the same idempotency
   key, never paid twice). FAILED: the gateway could not pay it out, so it was reversed. */
export const REFUND_STATUSES = ["REQUESTED", "PENDING", "PROCESSED", "FAILED", "REJECTED", "SUBMITTING"];
/* Refunds whose money has left, or is leaving, the school */
export const EXECUTED_REFUND_STATUSES = ["PENDING", "PROCESSED"];
/* Approved: executed, or waiting for the gateway's answer */
export const APPROVED_REFUND_STATUSES = ["SUBMITTING", ...EXECUTED_REFUND_STATUSES];
/* STAFF: issued in this system; GATEWAY: issued in the gateway's dashboard and reported by webhook */
export const REFUND_SOURCES = ["STAFF", "GATEWAY"];

/* General ledger (double entry). Normal balance: debit for ASSET and EXPENSE, credit for
   the others; a contra account (concessions) carries the opposite of its type's. */
export const LEDGER_ACCOUNT_TYPES = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"];
export const DEBIT_NORMAL_TYPES = ["ASSET", "EXPENSE"];

/* Every school's system accounts, created on first use. Keys and codes are stable. */
export const SYSTEM_ACCOUNTS = {
  CASH: { code: "1000", name: "Cash", accountType: "ASSET" },
  BANK: { code: "1010", name: "Bank", accountType: "ASSET" },
  GATEWAY_CLEARING: { code: "1020", name: "Payment gateway clearing", accountType: "ASSET" },
  RECEIVABLES: { code: "1100", name: "Accounts receivable – student fees", accountType: "ASSET" },
  /* The part of a gateway refund the books could not attribute (a refund's `unallocated`) */
  REFUND_SUSPENSE: { code: "1190", name: "Refund suspense (to review)", accountType: "ASSET" },
  STUDENT_CREDIT: { code: "2100", name: "Student credit (advances)", accountType: "LIABILITY" },
  OPENING_BALANCES: { code: "3000", name: "Opening balance equity", accountType: "EQUITY" },
  LATE_FEE_INCOME: { code: "4800", name: "Late-fee income", accountType: "INCOME" },
  CONCESSIONS: { code: "4900", name: "Concessions (contra-income)", accountType: "INCOME", isContra: true },
  GATEWAY_CHARGES: { code: "5800", name: "Payment gateway charges", accountType: "EXPENSE" }
};
/* One income account per fee head (system key FEE_INCOME), numbered 4101, 4102… */
export const FEE_INCOME_KEY = "FEE_INCOME";
export const FEE_INCOME_CODE_PREFIX = "41";
/* Kept by their sub-ledgers (invoices, student credit), so no manual journal entries */
export const CONTROL_ACCOUNT_KEYS = ["RECEIVABLES", "STUDENT_CREDIT"];
/* The account money moves through, by payment or refund method */
export const METHOD_ACCOUNT_KEYS = {
  CASH: "CASH",
  CHEQUE: "BANK",
  UPI: "BANK",
  CARD: "BANK",
  BANK_TRANSFER: "BANK",
  ONLINE: "GATEWAY_CLEARING",
  ORIGINAL: "GATEWAY_CLEARING"
};
/* What a journal entry came from. Other modules add their own (LIBRARY_FINE, PAYROLL_RUN…). */
export const JOURNAL_SOURCES = {
  INVOICE: "INVOICE",
  PAYMENT: "PAYMENT",
  REFUND: "REFUND",
  STUDENT_CREDIT: "STUDENT_CREDIT",
  SETTLEMENT: "SETTLEMENT",
  MANUAL: "MANUAL"
};

/* Gateways a school can bring its own keys for (BYOK) */
export const GATEWAY_PROVIDERS = ["razorpay"];
/* Smallest online payment in the school's currency, unless the payer clears the whole balance (D-21) */
export const MIN_ONLINE_PAYMENT = 100;
