import { created, done, ok } from "../../../../common/http/responses.js";
import { categoryService } from "../services/category.service.js";

export const categoryController = {
  list: async (req, res) =>
    ok(res, await categoryService.list(req.context), "Helpdesk categories retrieved successfully"),

  getById: async (req, res) =>
    ok(
      res,
      await categoryService.getById(req.context, req.params.categoryId),
      "Helpdesk category retrieved successfully"
    ),

  create: async (req, res) =>
    created(res, await categoryService.create(req.context, req.body), "Helpdesk category created successfully"),

  update: async (req, res) =>
    ok(
      res,
      await categoryService.update(req.context, req.params.categoryId, req.body),
      "Helpdesk category updated successfully"
    ),

  remove: async (req, res) => {
    const category = await categoryService.remove(req.context, req.params.categoryId);
    return done(res, `${category.name} removed`);
  },

  reorder: async (req, res) => ok(res, await categoryService.reorder(req.context, req.body), "Category order saved"),

  handlerOptions: async (req, res) =>
    ok(res, await categoryService.handlerOptions(req.context), "Possible handlers retrieved successfully")
};
