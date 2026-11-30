import { createCrudController } from "../../../../common/crud/crudController.js";
import { done, ok } from "../../../../common/http/responses.js";
import { accountService } from "../services/account.service.js";
import { roleChangeService } from "../services/roleChange.service.js";

const crud = createCrudController(accountService, { singular: "User", plural: "Users", idParam: "userId" });

export const accountController = {
  list: crud.list,
  getById: crud.getById,
  update: crud.update,

  deactivate: async (req, res) => {
    await accountService.deactivate(req.context, req.params.userId);
    return done(res, "User deactivated successfully");
  },

  restore: async (req, res) => {
    const user = await accountService.restore(req.context, req.params.userId);
    return ok(res, user, `${user.firstName} ${user.lastName}'s account is active again`);
  },

  /* The message names both roles, so the audit trail keeps the change (AR-C2A-3) */
  changeRole: async (req, res) => {
    const { user, from, to, profile } = await roleChangeService.change(req.context, req.params.userId, req.body.role);
    return ok(
      res,
      { ...user, previousRole: from, profile },
      `${user.firstName} ${user.lastName}'s role changed from ${from} to ${to}${profile === "kept" ? "" : ` (${profile})`}`
    );
  }
};
