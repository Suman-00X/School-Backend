import { createCrudController } from "../../../../common/crud/crudController.js";
import { done } from "../../../../common/http/responses.js";
import { staffService } from "../services/staff.service.js";

export const staffController = {
  ...createCrudController(staffService, {
    singular: "Staff member",
    plural: "Staff members",
    idParam: "staffId"
  }),

  deactivate: async (req, res) => {
    await staffService.deactivate(req.context, req.params.staffId);
    return done(res, "Staff member's account deactivated");
  }
};
