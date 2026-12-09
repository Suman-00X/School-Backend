import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { subjectController as controller } from "../controllers/subject.controller.js";
import { SUBJECT_PERMISSIONS as can } from "../permissions/subject.permissions.js";
import { subjectValidators as rules } from "../validators/subject.validator.js";
import { subjectResponses as out } from "../validators/subject.responses.js";

/* /api/v1/academics/subjects (shared across academic years) */
const router = createRouter();

router.post("/", authorize(can.create), validate(rules.create), responds(out.one), controller.create);
router.post("/bulk", authorize(can.create), validate(rules.createMany), responds(out.many), controller.createMany);
router.get("/", authorize(can.read), validate(rules.list), responds(out.many, { page: true }), controller.list);
router.get("/:subjectId", authorize(can.read), validate(rules.getById), responds(out.one), controller.getById);
router.patch("/:subjectId", authorize(can.update), validate(rules.update), responds(out.one), controller.update);
/* Only a record created by mistake that nothing uses yet (409 names what does) */
router.delete("/:subjectId", authorize(can.remove), validate(rules.getById), responds(out.removed), controller.remove);

export default router;
