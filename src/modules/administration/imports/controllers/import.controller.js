import { accepted, created, ok, paginated } from "../../../../common/http/responses.js";
import { importJob } from "../jobs/import.job.js";
import { importService } from "../services/import.service.js";
import { plural } from "../../../../common/utils/format.util.js";

const location = (res, job) => {
  res.locals.entityId = job.id;
  res.setHeader("Location", `/api/v1/administration/imports/${job.id}`);
};

const mappingSummary = job => {
  const mapped = job.fields.filter(f => f.column).length;
  const missing = job.missingRequired.length;
  return `${mapped} of ${job.fields.length} fields matched to columns; ${
    missing ? `${plural(missing, "required field")} still need a column` : "all required fields are mapped"
  }`;
};

export const importController = {
  types: async (req, res) => ok(res, await importService.types(req.context), "Import types retrieved successfully"),

  /* 201: the file is stored; confirm the column mapping, then start */
  upload: definition => async (req, res) => {
    const job = await importService.upload(req.context, definition, req.file, { ...req.query, ...req.body });
    location(res, job);
    return created(
      res,
      job,
      `${job.fileName}: ${plural(job.totalRows, "row")}, ${plural(job.columns.length, "column")}. ${mappingSummary(job)}. Review the mapping, then start the import.`
    );
  },

  updateMapping: async (req, res) => {
    const job = await importService.updateMapping(req.context, req.params.importId, req.body.mapping);
    return ok(res, job, `Mapping updated: ${mappingSummary(job)}`);
  },

  /* 200: every row checked as starting would, nothing written */
  dryRun: async (req, res) => {
    const job = await importService.dryRun(req.context, req.params.importId);
    const { wouldCreate, wouldSkip, failed } = job.dryRun;
    return ok(
      res,
      job,
      `Dry run: ${plural(wouldCreate, "row")} would be imported, ${wouldSkip} already in the school would be skipped, ${failed} need attention. Nothing was saved.`
    );
  },

  /* 202 Accepted: the import runs in the background; poll Location for progress */
  start: async (req, res) => {
    const job = await importService.start(req.context, req.params.importId, data => importJob.enqueue(data));
    location(res, job);
    return accepted(res, job, `Import accepted: ${plural(job.totalRows, "row")} queued`);
  },

  sendInvitations: async (req, res) => {
    const result = await importService.sendInvitations(req.context, req.params.importId);
    return ok(
      res,
      result,
      `${plural(result.invited, "invitation")} sent${result.skipped.length ? `; ${result.skipped.length} skipped` : ""}`
    );
  },

  /* Cancels an import being mapped; deletes a finished one */
  remove: async (req, res) => {
    const result = await importService.remove(req.context, req.params.importId);
    return result.cancelled ? ok(res, result.cancelled, "Import cancelled") : ok(res, null, "Import deleted");
  },

  list: async (req, res) =>
    paginated(res, await importService.list(req.context, req.query), "Imports retrieved successfully"),

  getById: async (req, res) =>
    ok(res, await importService.getById(req.context, req.params.importId), "Import retrieved successfully"),

  template: definition => (req, res) => {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${definition.slug}-import-template.csv"`);
    return res.send(importService.template(definition));
  }
};
