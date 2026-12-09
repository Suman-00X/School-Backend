import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { behaviourRemarkController as controller } from "../controllers/behaviourRemark.controller.js";
import {
  BEHAVIOUR_FOLLOW_UP_PERMISSIONS as followUps,
  BEHAVIOUR_REMARK_PERMISSIONS as can
} from "../permissions/behaviourRemark.permissions.js";
import { behaviourRemarkValidators as rules } from "../validators/behaviourRemark.validator.js";
import { behaviourResponses as out } from "../validators/behaviourRemark.responses.js";

/* /api/v1/academics/behaviour-remarks: students' behaviour log books, in the header's year */
const router = createRouter();

router.post("/", authorize(can.record), validate(rules.create), inYear, responds(out.remark), controller.create);
router.get(
  "/",
  authorize(can.read),
  validate(rules.list),
  inYear,
  responds(out.remarks, { page: true }),
  controller.list
);
/* Counts per month, category and severity, points, and students to watch */
router.get("/trends", authorize(can.read), validate(rules.trends), inYear, responds(out.trends), controller.trends);
/* Net merit points per student of a section or a class */
router.get(
  "/leaderboard",
  authorize(can.read),
  validate(rules.leaderboard),
  inYear,
  responds(out.leaderboard),
  controller.leaderboard
);
router.get(
  "/students/:studentId/summary",
  authorize(can.read),
  validate(rules.summary),
  inYear,
  responds(out.summary),
  controller.summary
);
router.get("/:remarkId", authorize(can.read), validate(rules.getById), responds(out.detail), controller.getById);
router.patch(
  "/:remarkId",
  authorize(can.record),
  validate(rules.update),
  inYear,
  responds(out.remark),
  controller.update
);
router.delete(
  "/:remarkId",
  authorize(can.record),
  validate(rules.getById),
  inYear,
  responds(out.removed),
  controller.remove
);
/* Staff notes (never shown to the family) and follow-ups */
router.post(
  "/:remarkId/notes",
  authorize(can.record),
  validate(rules.addNote),
  inYear,
  responds(out.note),
  controller.addNote
);
router.delete(
  "/:remarkId/notes/:noteId",
  authorize(can.record),
  validate(rules.removeNote),
  inYear,
  responds(out.removed),
  controller.removeNote
);
router.post(
  "/:remarkId/follow-ups",
  authorize(followUps.manage),
  validate(rules.addFollowUp),
  inYear,
  responds(out.followUp),
  controller.addFollowUp
);

export default router;
