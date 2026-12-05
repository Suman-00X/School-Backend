import { created, done, ok, paginated } from "../../../../common/http/responses.js";
import { feeSlabService } from "../services/feeSlab.service.js";

export const feeSlabController = {
  create: async (req, res) => {
    const slab = await feeSlabService.create(req.context, req.body);
    return created(res, slab, `Fee slab ${slab.name} added`);
  },

  list: async (req, res) =>
    paginated(res, await feeSlabService.list(req.context, req.query), "Fee slabs retrieved successfully"),

  update: async (req, res) => {
    const slab = await feeSlabService.update(req.context, req.params.feeSlabId, req.body);
    return ok(res, slab, `Fee slab ${slab.name} updated`);
  },

  remove: async (req, res) => {
    const slab = await feeSlabService.remove(req.context, req.params.feeSlabId);
    return done(res, `Fee slab ${slab.name} removed`);
  }
};
