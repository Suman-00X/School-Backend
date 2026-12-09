import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { resolveAcademicYear as inYear } from "../../shared/middlewares/academicYear.middleware.js";
import { examController as controller } from "../controllers/exam.controller.js";
import { examPaperController as papers } from "../controllers/examPaper.controller.js";
import { EXAM_PERMISSIONS as can } from "../permissions/exam.permissions.js";
import { examValidators as rules } from "../validators/exam.validator.js";
import { examResponses as out } from "../validators/exam.responses.js";

/* /api/v1/academics/exams */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), inYear, responds(out.one), controller.create);
router.post(
  "/bulk",
  authorize(can.create),
  validate(rules.createMany),
  inYear,
  responds(out.many),
  controller.createMany
);
router.get("/", authorize(can.read), validate(rules.list), inYear, responds(out.many, { page: true }), controller.list);
router.get("/:examId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:examId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);
router.delete("/:examId", authorize(can.remove), validate(rules.remove), responds(out.removed), controller.remove);

/* /:examId/result-publication is served by report-cards (it stores report snapshots) */

/* /api/v1/academics/exams/:examId/papers */
router.get(
  "/:examId/papers",
  authorize(can.read),
  validate(rules.listPapers),
  responds(out.papers, { page: true }),
  papers.list
);
router.post(
  "/:examId/papers",
  authorize(can.managePapers),
  validate(rules.createPaper),
  responds(out.paper),
  papers.create
);
router.patch(
  "/:examId/papers/:paperId",
  authorize(can.managePapers),
  validate(rules.updatePaper),
  responds(out.paper),
  papers.update
);
router.delete(
  "/:examId/papers/:paperId",
  authorize(can.managePapers),
  validate(rules.removePaper),
  responds(out.removed),
  papers.remove
);

export default router;
