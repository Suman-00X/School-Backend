import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { enrollmentController as controller } from "../controllers/enrollment.controller.js";
import { ENROLLMENT_PERMISSIONS as can } from "../permissions/enrollment.permissions.js";
import { enrollmentValidators as rules } from "../validators/enrollment.validator.js";
import { enrollmentResponses as out } from "../validators/enrollment.responses.js";

/* /api/v1/academics/enrollments */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), inYear, responds(out.one), controller.create);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);

/* The school's roll-number rule (before /:enrollmentId) */
router.get("/policy", authorize(can.readPolicy), responds(out.policy), controller.getPolicy);
router.patch(
  "/policy",
  authorize(can.managePolicy),
  validate(rules.updatePolicy),
  responds(out.policy),
  controller.updatePolicy
);

/* Renumber sections of the selected year by the rule (action, 200; dryRun previews) */
router.post(
  "/roll-number-assignments",
  authorize(can.assignRollNumbers),
  validate(rules.assignRollNumbers),
  inYear,
  responds(out.rollNumbers, { status: 200 }),
  controller.assignRollNumbers
);

router.patch("/:enrollmentId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);

/* A promotion creates the next year's enrollment; both years are in the body. Before the old
   year ends it needs confirmEarly and keeps the old enrollment open until the new year is
   current. Each promotion is kept (the header's year as the source) and can be undone. */
router.post("/promotions", authorize(can.promote), validate(rules.promote), responds(out.promoted), controller.promote);
router.post(
  "/promotions/bulk",
  authorize(can.promote),
  validate(rules.promoteSection),
  responds(out.sectionPromoted),
  controller.promoteSection
);
router.get(
  "/promotions",
  authorize(can.promote),
  validate(rules.listPromotions),
  inYear,
  responds(out.promotions, { page: true }),
  controller.listPromotions
);
router.delete(
  "/promotions/:promotionId",
  authorize(can.promote),
  validate(rules.undoPromotion),
  responds(out.undone),
  controller.undoPromotion
);

export default router;
