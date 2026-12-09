import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { stockCheckController as controller } from "../controllers/stockCheck.controller.js";
import { STOCK_CHECK_PERMISSIONS as can } from "../permissions/stockCheck.permissions.js";
import { stockCheckValidators as rules } from "../validators/stockCheck.validator.js";
import { stockCheckResponses as out } from "../validators/stockCheck.responses.js";

/* /api/v1/library/stock-checks: stock-taking */
const router = createRouter();

router.post("/", authorize(can.manage), validate(rules.start), responds(out.one), controller.start);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:stockCheckId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.post("/:stockCheckId/scans", authorize(can.manage), validate(rules.scan), responds(out.scans), controller.scan);
router.get(
  "/:stockCheckId/missing",
  authorize(can.read),
  validate(rules.missing),
  responds(out.missing, { page: true }),
  controller.missing
);
router.get(
  "/:stockCheckId/unexpected",
  authorize(can.read),
  validate(rules.unexpected),
  responds(out.unexpected, { page: true }),
  controller.unexpected
);
router.post(
  "/:stockCheckId/closure",
  authorize(can.manage),
  validate(rules.close),
  responds(out.one, { status: 200 }),
  controller.close
);

export default router;
