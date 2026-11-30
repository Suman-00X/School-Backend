import { z } from "../../../../common/validation/zod.js";
import { idParams, patchBody, text } from "../../../../common/validation/schemas.js";

const content = { title: text(150), body: text(30_000) };
const params = idParams("noticeId");

export const noticeValidators = {
  create: {
    body: z.object({
      title: content.title.optional(),
      body: content.body.optional(),
      fromTemplate: z.boolean().optional()
    })
  },
  getById: { params },
  update: { params, body: patchBody(z.object(content)) },
  remove: { params },
  publish: { params }
};
