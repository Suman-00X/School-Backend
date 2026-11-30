import { z } from "../../../../common/validation/zod.js";
import { id, idParams } from "../../../../common/validation/schemas.js";
import { PARENT_CHANGEABLE_PURPOSES } from "../../../privacy/shared/constants/privacy.constants.js";

export const portalPrivacyValidators = {
  acknowledge: { body: z.object({ noticeId: id() }) },
  consents: { params: idParams("studentId") },
  changeConsent: {
    params: z.object({ studentId: id(), purpose: z.enum(PARENT_CHANGEABLE_PURPOSES) }),
    body: z.object({ given: z.boolean() })
  }
};
