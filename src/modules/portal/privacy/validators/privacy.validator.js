import { z } from "../../../../common/validation/zod.js";
import { id, idParams, text } from "../../../../common/validation/schemas.js";
import {
  PARENT_CHANGEABLE_PURPOSES,
  PRIVACY_REQUEST_TYPES
} from "../../../privacy/shared/constants/privacy.constants.js";

/* No format: the API's JSON; json or html: a file to save */
const format = z.object({ format: z.enum(["json", "html"]).optional() });

export const portalPrivacyValidators = {
  acknowledge: { body: z.object({ noticeId: id() }) },
  consents: { params: idParams("studentId") },
  changeConsent: {
    params: z.object({ studentId: id(), purpose: z.enum(PARENT_CHANGEABLE_PURPOSES) }),
    body: z.object({ given: z.boolean() })
  },
  myData: { query: format },
  childData: { params: idParams("studentId"), query: format },
  request: {
    body: z.object({
      type: z.enum(Object.keys(PRIVACY_REQUEST_TYPES)),
      /* A parent's or student's request about the child */
      studentId: id().optional(),
      details: text(3000)
    })
  }
};
