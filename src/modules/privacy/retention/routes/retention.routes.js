import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { retentionController as controller } from "../controllers/retention.controller.js";
import { RETENTION_PERMISSIONS as can } from "../permissions/retention.permissions.js";
import { retentionValidators as rules } from "../validators/retention.validator.js";

/* /api/v1/privacy/retention: the purge history, and a purge run now (it also runs nightly) */
const router = createRouter();

router.get("/runs", authorize(can.read), validate(rules.listRuns), controller.listRuns);
router.post("/runs", authorize(can.run), validate(rules.run), controller.run);

export default router;
