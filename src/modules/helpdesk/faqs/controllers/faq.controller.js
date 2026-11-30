import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { faqService } from "../services/faq.service.js";

export const faqController = {
  list: async (req, res) =>
    paginated(res, await faqService.list(req.context, req.query), "FAQs retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await faqService.getById(req.context, req.params.faqId), "FAQ retrieved successfully"),

  create: async (req, res) => {
    const faq = await faqService.create(req.context, req.body);
    return created(res, faq, faq.isPublished ? "FAQ published" : "FAQ saved as a draft");
  },

  update: async (req, res) =>
    ok(res, await faqService.update(req.context, req.params.faqId, req.body), "FAQ updated successfully"),

  remove: async (req, res) => {
    await faqService.remove(req.context, req.params.faqId);
    return done(res, "FAQ removed");
  },

  /* Readers */
  read: async (req, res) => ok(res, await faqService.forReader(req.context, req.query), "FAQs retrieved successfully"),

  vote: async (req, res) =>
    ok(res, await faqService.vote(req.context, req.params.faqId, req.body), "Thank you for your feedback")
};
