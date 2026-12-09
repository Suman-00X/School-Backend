import { z } from "../../../../common/validation/zod.js";
import { listMeta, named, tableRow, wire } from "../../../../common/openapi/responses.js";
import { journalEntries, journalLines, ledgerAccounts } from "../models/ledger.schema.js";
import { FinanceActorBrief, FinanceStudentBrief } from "../../shared/validators/finance.responses.js";

/* What /api/v1/finance/ledger answers (AUD-174) */

const balanceSide = z.enum(["DEBIT", "CREDIT"]);

const LedgerAccountBase = tableRow(ledgerAccounts).extend({
  /* A system account (cash, fee income…): it cannot be removed */
  isSystem: z.boolean(),
  /* The side its balance grows on */
  normalBalance: balanceSide,
  /* It has journal lines: it can no longer be removed */
  inUse: z.boolean()
});

export const LedgerAccount = named(
  "LedgerAccount",
  LedgerAccountBase.extend({
    /* Fee income accounts: their fee head (absent on a new account) */
    feeHead: z.object({ id: wire.id(), name: z.string(), code: z.string() }).nullable().optional()
  })
);

export const JournalEntry = named(
  "JournalEntry",
  tableRow(journalEntries).extend({
    lines: z.array(
      tableRow(journalLines).extend({
        account: tableRow(ledgerAccounts).pick({ id: true, code: true, name: true, accountType: true }),
        student: FinanceStudentBrief.nullable()
      })
    ),
    poster: FinanceActorBrief.nullable(),
    /* The entry that reversed it */
    reversedBy: z.object({ id: wire.id(), entryNumber: z.string() }).nullable()
  })
);

/* An account as reports name it */
const accountSummary = {
  accountId: wire.id(),
  code: z.string(),
  name: z.string(),
  accountType: tableRow(ledgerAccounts).shape.accountType,
  isContra: z.boolean()
};

/* GET …/accounts/:accountId/ledger rows: each line with the balance after it, in the
   account's normal direction */
export const AccountLedgerLine = named(
  "AccountLedgerLine",
  z.object({
    entryId: wire.id(),
    entryNumber: z.string(),
    entryDate: wire.date(),
    narration: z.string(),
    sourceType: z.string(),
    sourceId: wire.id(),
    lineId: wire.id(),
    debit: wire.money(),
    credit: wire.money(),
    studentId: wire.id().nullable(),
    memo: z.string().nullable(),
    balance: wire.money()
  })
);

export const AccountLedgerMeta = named(
  "AccountLedgerMeta",
  listMeta.extend({
    account: z.object({ ...accountSummary, normalBalance: balanceSide }),
    /* null: from the first entry */
    from: wire.date().nullable(),
    to: wire.date(),
    openingBalance: wire.money(),
    debits: wire.money(),
    credits: wire.money(),
    closingBalance: wire.money()
  })
);

export const TrialBalance = named(
  "TrialBalance",
  z.object({
    asOf: wire.date(),
    /* Accounts with a balance, in the debit or the credit column */
    accounts: z.array(z.object({ ...accountSummary, debit: wire.money(), credit: wire.money() })),
    totals: z.object({ debit: wire.money(), credit: wire.money() }),
    balanced: z.boolean()
  })
);

const incomeLines = z.array(z.object({ ...accountSummary, amount: wire.money() }));

export const IncomeSummary = named(
  "IncomeSummary",
  z.object({
    from: wire.date(),
    to: wire.date(),
    feeIncome: z.object({ byFeeHead: incomeLines, total: wire.money() }),
    lateFees: wire.money(),
    /* Negative: concessions reduce income */
    concessions: wire.money(),
    otherIncome: z.object({ accounts: incomeLines, total: wire.money() }),
    netIncome: wire.money(),
    expenses: z.object({ accounts: incomeLines, total: wire.money() }),
    surplus: wire.money()
  })
);

export const ledgerResponses = {
  account: LedgerAccount,
  accounts: z.array(LedgerAccount),
  accountLedger: z.array(AccountLedgerLine),
  accountLedgerMeta: AccountLedgerMeta,
  entry: JournalEntry,
  entries: z.array(JournalEntry),
  trialBalance: TrialBalance,
  incomeSummary: IncomeSummary,
  removed: z.null()
};
