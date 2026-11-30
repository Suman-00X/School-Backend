import { created, ok } from "../../../../common/http/responses.js";
import { noticeService } from "../services/notice.service.js";

export const noticeController = {
  list: async (req, res) => ok(res, await noticeService.list(req.context), "Privacy notices retrieved successfully"),

  template: async (req, res) =>
    ok(res, await noticeService.template(req.context), "Template retrieved: review it before publishing"),

  getById: async (req, res) =>
    ok(res, await noticeService.getById(req.context, req.params.noticeId), "Privacy notice retrieved successfully"),

  create: async (req, res) => {
    const notice = await noticeService.createDraft(req.context, req.body);
    res.locals.entityId = notice.id;
    return created(res, notice, "Draft privacy notice created");
  },

  update: async (req, res) =>
    ok(res, await noticeService.update(req.context, req.params.noticeId, req.body), "Draft privacy notice updated"),

  remove: async (req, res) =>
    ok(res, await noticeService.remove(req.context, req.params.noticeId), "Draft privacy notice deleted"),

  publish: async (req, res) => {
    const notice = await noticeService.publish(req.context, req.params.noticeId);
    return ok(
      res,
      notice,
      `Privacy notice version ${notice.version} published: everyone acknowledges it at their next sign-in`
    );
  }
};
