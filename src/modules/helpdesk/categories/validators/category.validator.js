import { z } from "../../../../common/validation/zod.js";
import { id, idParams, name, optionalText, patchBody } from "../../../../common/validation/schemas.js";
import { RAISER_GROUPS } from "../../shared/constants/helpdesk.constants.js";
import { unique } from "../../../../common/utils/collection.util.js";

/* No defaults here: a PATCH must not fill in fields it did not send (the service defaults a new category) */
const fields = z.object({
  name: name(80),
  description: optionalText(300),
  /* Who may raise tickets in it */
  raiserGroups: z.array(z.enum(RAISER_GROUPS)).min(1).max(RAISER_GROUPS.length).transform(unique),
  allowAnonymous: z.boolean(),
  /* SLA disabled (D-89): calendar hours, up to 30 days to answer and 90 days to resolve
  firstResponseHours: z.number().int().min(1).max(720),
  resolutionHours: z.number().int().min(1).max(2160),
  */
  isEnabled: z.boolean(),
  /* The employees who work its tickets (the whole list: replaces the current handlers) */
  handlerIds: z.array(id()).max(50).transform(unique)
});

/* SLA disabled (D-89): add .refine(hoursInOrder, hoursMessage) to create and update again
const hoursInOrder = body =>
  body.firstResponseHours === undefined ||
  body.resolutionHours === undefined ||
  body.resolutionHours >= body.firstResponseHours;
const hoursMessage = { path: ["resolutionHours"], message: "must be at least the first-response hours" };
*/

const params = idParams("categoryId");

export const categoryValidators = {
  create: {
    body: fields.partial({ description: true, allowAnonymous: true, isEnabled: true, handlerIds: true })
  },
  getById: { params },
  update: { params, body: patchBody(fields) },
  remove: { params },
  reorder: { body: z.object({ categoryIds: z.array(id()).min(1).max(200).transform(unique) }) }
};
