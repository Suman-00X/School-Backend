import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { ledgerController as controller } from "../controllers/ledger.controller.js";
import { LEDGER_PERMISSIONS as can } from "../permissions/ledger.permissions.js";
import { ledgerValidators as rules } from "../validators/ledger.validator.js";
import { ledgerResponses as out } from "../validators/ledger.responses.js";

/* /api/v1/finance/ledger: chart of accounts, journal, trial balance, income summary */
const router = createRouter();

router.get(
  "/accounts",
  authorize(can.read),
  validate(rules.listAccounts),
  responds(out.accounts, { page: true }),
  controller.listAccounts
);
router.post(
  "/accounts",
  authorize(can.manageAccounts),
  validate(rules.createAccount),
  responds(out.account),
  controller.createAccount
);
router.get(
  "/accounts/:accountId",
  authorize(can.read),
  validate(rules.getAccount),
  responds(out.account),
  controller.getAccount
);
router.patch(
  "/accounts/:accountId",
  authorize(can.manageAccounts),
  validate(rules.updateAccount),
  responds(out.account),
  controller.updateAccount
);
router.delete(
  "/accounts/:accountId",
  authorize(can.manageAccounts),
  validate(rules.removeAccount),
  responds(out.removed),
  controller.removeAccount
);
/* The account's lines with a running balance */
router.get(
  "/accounts/:accountId/ledger",
  authorize(can.read),
  validate(rules.accountLedger),
  responds(out.accountLedger, { meta: out.accountLedgerMeta }),
  controller.accountLedger
);

router.get(
  "/journal-entries",
  authorize(can.read),
  validate(rules.listEntries),
  responds(out.entries, { page: true }),
  controller.listEntries
);
router.post(
  "/journal-entries",
  authorize(can.post),
  validate(rules.createEntry),
  responds(out.entry),
  controller.createEntry
);
router.get(
  "/journal-entries/:entryId",
  authorize(can.read),
  validate(rules.getEntry),
  responds(out.entry),
  controller.getEntry
);
router.post(
  "/journal-entries/:entryId/reversal",
  authorize(can.post),
  validate(rules.reverseEntry),
  responds(out.entry),
  controller.reverseEntry
);

router.get(
  "/trial-balance",
  authorize(can.read),
  validate(rules.trialBalance),
  responds(out.trialBalance),
  controller.trialBalance
);
router.get(
  "/income-summary",
  authorize(can.read),
  validate(rules.incomeSummary),
  responds(out.incomeSummary),
  controller.incomeSummary
);

export default router;
