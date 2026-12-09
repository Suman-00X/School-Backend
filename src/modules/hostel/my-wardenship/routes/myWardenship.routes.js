import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { responds } from "../../../../common/openapi/responses.js";
import { myWardenshipController as controller } from "../controllers/myWardenship.controller.js";
import { MY_WARDENSHIP_PERMISSIONS as can } from "../permissions/myWardenship.permissions.js";
import { myWardenshipResponses as out } from "../validators/myWardenship.responses.js";

/* /api/v1/hostel/my-wardenship: the hostels the signed-in person is warden of, with who sleeps where today */
const router = createRouter();

router.get("/", authorize(can.read), validate({}), responds(out.mine), controller.get);

export default router;
