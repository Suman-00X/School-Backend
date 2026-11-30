import { createRouter } from "../../../../common/http/router.js";
import { authorize } from "../../../../common/auth/authorize.middleware.js";
import { validate } from "../../../../common/validation/validate.middleware.js";
import { faqController as controller } from "../controllers/faq.controller.js";
import { FAQ_PERMISSIONS as can } from "../permissions/faq.permissions.js";
import { faqValidators as rules, readerFaqValidators as readerRules } from "../validators/faq.validator.js";

/* /api/v1/helpdesk/faqs: writing the FAQs (helpdesk managers and admins), drafts included */
const router = createRouter();

router.get("/", authorize(can.manage), validate(rules.list), controller.list);
router.post("/", authorize(can.manage), validate(rules.create), controller.create);
router.get("/:faqId", authorize(can.manage), validate(rules.getById), controller.getById);
router.patch("/:faqId", authorize(can.manage), validate(rules.update), controller.update);
router.delete("/:faqId", authorize(can.manage), validate(rules.remove), controller.remove);

export default router;

/* Reading them, under the raiser routes' permission (`can`): employees at /helpdesk/me/faqs,
   students and parents at /me/helpdesk/faqs */
export const readerFaqRoutes = canRead => {
  const reader = createRouter();
  reader.get("/faqs", authorize(canRead), validate(readerRules.list), controller.read);
  /* { helpful }: "Was this helpful?" (a new answer replaces the caller's) */
  reader.put("/faqs/:faqId/vote", authorize(canRead), validate(readerRules.vote), controller.vote);
  return reader;
};
