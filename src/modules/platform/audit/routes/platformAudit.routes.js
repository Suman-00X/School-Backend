import { createRouter } from "../../../../common/http/router.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { platformAuditController as controller } from "../controllers/platformAudit.controller.js";
import { platformAuditValidators as rules } from "../validators/platformAudit.validator.js";

/* /api/v1/platform/audit-log (system admins only; see platform/index.js). Read-only: there is
   no route that changes or removes an entry. */
const router = createRouter();

router.get("/", validate(rules.list), controller.list);

export default router;
