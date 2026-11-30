import { createCrudController } from "../../../../common/crud/crudController.js";
import { ok } from "../../../../common/http/responses.js";
import { parentService } from "../services/parent.service.js";
import { parentFields } from "../services/parentFields.service.js";

const crud = createCrudController(parentService, { singular: "Parent", plural: "Parents", idParam: "parentId" });

export const parentController = {
  ...crud,

  /* A read that shows the sensitive fields is recorded (who read whose; never the values) */
  getById: async (req, res) => {
    const parent = await parentService.getById(req.context, req.params.parentId);
    if ((await parentFields.accessOf(req.context)).sensitive) {
      res.locals.auditRead = { access: "SENSITIVE_READ", entityId: parent.id, summary: `Parent ${parent.parentCode}` };
    }
    return ok(res, parent, "Parent retrieved successfully");
  }
};
