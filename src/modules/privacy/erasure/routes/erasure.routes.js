import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { erasureController as controller } from "../controllers/erasure.controller.js";
import { ERASURE_PERMISSIONS as can } from "../permissions/erasure.permissions.js";
import { erasureValidators as rules } from "../validators/erasure.validator.js";

/* /api/v1/privacy/erasures: erase a person (ADMIN), and the record of every erasure */
export const erasureRouter = createRouter();

erasureRouter.get("/preview", authorize(can.read), validate(rules.preview), controller.preview);
erasureRouter.get("/", authorize(can.read), validate(rules.list), controller.list);
erasureRouter.post("/", authorize(can.erase), validate(rules.erase), controller.erase);

/* /api/v1/privacy/statutory-records: what is kept of erased people, decrypted (ADMIN) */
export const statutoryRecordRouter = createRouter();

statutoryRecordRouter.get("/", authorize(can.read), validate(rules.listStatutory), controller.listStatutory);
statutoryRecordRouter.get("/:recordId", authorize(can.read), validate(rules.getStatutory), controller.getStatutory);
