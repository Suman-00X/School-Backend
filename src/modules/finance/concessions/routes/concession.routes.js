import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { concessionController as controller } from "../controllers/concession.controller.js";
import { CONCESSION_PERMISSIONS as can } from "../permissions/concession.permissions.js";
import { concessionValidators as rules } from "../validators/concession.validator.js";
import { concessionResponses as out } from "../validators/concession.responses.js";

/* /api/v1/finance/concessions and /api/v1/finance/concession-grants */
export const concessionRoutes = createRouter();
concessionRoutes.post("/", authorize(can.manage), validate(rules.create), responds(out.one), controller.create);
concessionRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.list),
  responds(out.many, { page: true }),
  controller.list
);
concessionRoutes.get(
  "/:concessionId",
  authorize(can.read),
  validate(rules.getById),
  responds(out.one),
  controller.getById
);
concessionRoutes.patch(
  "/:concessionId",
  authorize(can.manage),
  validate(rules.update),
  responds(out.one),
  controller.update
);
concessionRoutes.delete(
  "/:concessionId",
  authorize(can.manage),
  validate(rules.remove),
  responds(out.removed),
  controller.remove
);

export const concessionGrantRoutes = createRouter();
concessionGrantRoutes.post(
  "/",
  authorize(can.manage),
  validate(rules.grant),
  responds(out.grantChange),
  controller.grant
);
concessionGrantRoutes.get(
  "/",
  authorize(can.read),
  validate(rules.listGrants),
  responds(out.grants, { page: true }),
  controller.listGrants
);
concessionGrantRoutes.delete(
  "/:grantId",
  authorize(can.manage),
  validate(rules.revoke),
  responds(out.grantChange),
  controller.revoke
);
