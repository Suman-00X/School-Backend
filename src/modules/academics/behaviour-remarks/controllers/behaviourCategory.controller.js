import { created, done, ok } from "../../../../common/http/responses.js";
import { behaviourCategoryService } from "../services/behaviourCategory.service.js";

export const behaviourCategoryController = {
  list: async (req, res) =>
    ok(res, await behaviourCategoryService.list(req.context, req.query), "Behaviour categories retrieved successfully"),

  create: async (req, res) =>
    created(res, await behaviourCategoryService.create(req.context, req.body), "Behaviour category added"),

  update: async (req, res) => {
    const category = await behaviourCategoryService.update(req.context, req.params.categoryId, req.body);
    const message =
      req.body.active === false
        ? "Behaviour category deactivated; entries that use it keep it"
        : req.body.active === true
          ? "Behaviour category is in use again"
          : "Behaviour category updated";
    return ok(res, category, message);
  },

  reorder: async (req, res) =>
    ok(
      res,
      await behaviourCategoryService.reorder(req.context, req.body.categoryIds),
      "Behaviour categories reordered"
    ),

  remove: async (req, res) => {
    await behaviourCategoryService.remove(req.context, req.params.categoryId);
    return done(res, "Behaviour category removed");
  }
};
