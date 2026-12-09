import { hasPermission } from "../../../../common/auth/grants.js";
import { transaction } from "../../../../common/database/postgres.js";
import { publish } from "../../../../common/events/events.js";
import { conflict, forbidden, notFound, unprocessable } from "../../../../common/http/errors.js";
import { safeErrorMessage } from "../../../../common/http/errorHandler.middleware.js";
import { parseCsvTable } from "../../../../common/import/csv.js";
import { storage } from "../../../../common/storage/storage.js";
import { credentialService } from "../../../auth/credentials/index.js";
import { accountService } from "../../../users/accounts/index.js";
import { applyMapping, missingRequired, suggestMapping } from "../../shared/utils/importFields.util.js";
import { IMPORT_DEFINITIONS, definitionOf } from "../definitions/index.js";
import { MAX_RECORDED_ERRORS, PREVIEW_ROWS } from "../models/importJob.model.js";
import { IMPORT_TYPE_PERMISSIONS } from "../permissions/import.permissions.js";
import { importJobRepository } from "../repositories/importJob.repository.js";
import { csvQuote } from "../../../../common/export/csv.js";

export const IMPORT_COMPLETED = "administration.import.completed";

const MAX_ROWS = 5000;
const FINISHED = ["COMPLETED", "FAILED", "CANCELLED"];
/* Rows written in one transaction (AUD-084), each in its own savepoint so a bad row is rolled
   back alone; progress is saved after each commit */
const ROWS_PER_TRANSACTION = 25;
const INVITE_BATCH = 500;

/* A row error as the import keeps it: what went wrong, never the row's values (emails, phone
   numbers, quoted values become placeholders), so the record of a finished import holds no
   one's personal data (AUD-066) */
export const withoutRowData = message =>
  String(message)
    .replace(/[^\s"'@]+@[^\s"'@]+/g, "[email]")
    .replace(/"[^"]*"|'[^']*'/g, "[value]")
    .replace(/\+?\d[\d\s-]{4,}\d/g, "[number]");

/* The uploaded file and the preview rows go once an import has run or was given up */
const discardRowData = async (tenantId, job) => {
  if (job?.storageKey) await storage.remove(job.storageKey).catch(() => {});
  await importJobRepository.update(tenantId, job.id ?? job._id, { $unset: { storageKey: 1, sampleRows: 1 } });
};

const describeIssues = error => error.issues.map(i => `${i.path.join(".") || "row"} ${i.message}`).join("; ");

/* The caller may run this kind of import (students: the office; fee balances: finance…) */
const assertMayImport = async (ctx, definition) => {
  if (!(await hasPermission(ctx, IMPORT_TYPE_PERMISSIONS[definition.permission]))) {
    throw forbidden(`You do not have permission to import ${definition.label.toLowerCase()}`);
  }
};

/* An import the caller may see: 404 for another type the caller cannot import, as for none */
const findJob = async (ctx, importId) => {
  const job = await importJobRepository.findById(ctx.tenantId, importId);
  if (!job || !(await hasPermission(ctx, IMPORT_TYPE_PERMISSIONS[definitionOf(job.type).permission])))
    throw notFound("Import");
  return job;
};

const loadMapping = async (ctx, importId) => {
  const job = await findJob(ctx, importId);
  if (job.status !== "MAPPING")
    throw conflict(`This import is ${job.status.toLowerCase()}; its mapping can no longer change`);
  return job;
};

/* Every mapped column must exist, every field must be the import's, and no column may feed two fields */
const checkMapping = (fields, headers, mapping) => {
  const names = new Set(fields.map(f => f.field));
  const strange = Object.keys(mapping).filter(field => !names.has(field));
  if (strange.length) throw unprocessable(`This import has no field ${strange.map(f => `"${f}"`).join(", ")}`);
  const unknown = Object.values(mapping).filter(header => !headers.includes(header));
  if (unknown.length) throw unprocessable(`The file has no column named ${unknown.map(h => `"${h}"`).join(", ")}`);
  const seen = new Map();
  for (const [field, header] of Object.entries(mapping)) {
    if (seen.has(header)) throw unprocessable(`Column "${header}" is mapped to both ${seen.get(header)} and ${field}`);
    seen.set(header, field);
  }
};

const withoutNull = mapping => Object.fromEntries(Object.entries(mapping).filter(([, header]) => header !== null));

/* Rows of a file through the mapping and the row validator:
   [{ rowNumber, row } | { rowNumber, error }] */
const parseRows = (definition, job, headers, rows) => {
  const schema = definition.rowSchema(job.options);
  return rows.map((cells, index) => {
    const rowNumber = index + 2; /* line 1 is the header */
    const parsed = schema.safeParse(
      applyMapping(
        headers,
        job.mapping,
        cells.map(cell => (cell === "" ? undefined : cell))
      )
    );
    return parsed.success ? { rowNumber, row: parsed.data } : { rowNumber, error: describeIssues(parsed.error) };
  });
};

/* What each row would do, without writing: [{ rowNumber, action: CREATE|SKIP, message? } | { rowNumber, error }].
   The definition checks the rows in file order against the school's records and the rows above. */
const checkRows = async (ctx, definition, job, parsed) => {
  const context = await definition.load(
    ctx,
    job.options,
    parsed.filter(p => p.row).map(p => p.row)
  );
  const results = [];
  for (const entry of parsed) {
    if (entry.error) {
      results.push(entry);
      continue;
    }
    try {
      const plan = await definition.check(ctx, entry.row, context, job.options, { rowNumber: entry.rowNumber });
      results.push({ rowNumber: entry.rowNumber, action: plan.action, message: plan.message });
    } catch (error) {
      results.push({ rowNumber: entry.rowNumber, error: safeErrorMessage(error) });
    }
  }
  return results;
};

const readFile = async job => {
  const chunks = [];
  for await (const chunk of await storage.getStream(job.storageKey)) chunks.push(chunk);
  return parseCsvTable(Buffer.concat(chunks), { maxRows: MAX_ROWS });
};

/* What the mapping screen needs: fields, columns with sample values, and how the first rows
   would import (checked against the school's records; nothing is written) */
const mappingView = async (ctx, job) => {
  const definition = definitionOf(job.type);
  const fields = definition.fields(job.options);
  const mappedHeaders = new Set(Object.values(job.mapping));
  const missing = missingRequired(fields, job.mapping);
  const checked = missing.length
    ? parseRows(definition, job, job.columns, job.sampleRows)
    : await checkRows(ctx, definition, job, parseRows(definition, job, job.columns, job.sampleRows));
  return {
    fields: fields.map(({ field, label, required, hint }) => ({
      field,
      label,
      required,
      ...(hint && { hint }),
      column: job.mapping[field] ?? null
    })),
    columns: job.columns.map((header, i) => ({
      header,
      mapped: mappedHeaders.has(header),
      samples: job.sampleRows.slice(0, 3).map(row => row[i] ?? "")
    })),
    missingRequired: missing.map(f => f.field),
    preview: checked.map(entry =>
      entry.error
        ? { row: entry.rowNumber, ok: false, message: entry.error }
        : entry.action === "SKIP"
          ? { row: entry.rowNumber, ok: true, skip: true, message: entry.message }
          : { row: entry.rowNumber, ok: true }
    )
  };
};

export const importService = {
  /* The kinds of import, with the fields each fills (for the upload screen) */
  types: async ctx => {
    const allowed = [];
    for (const definition of IMPORT_DEFINITIONS) {
      if (await hasPermission(ctx, IMPORT_TYPE_PERMISSIONS[definition.permission])) {
        allowed.push({
          type: definition.type,
          slug: definition.slug,
          label: definition.label,
          description: definition.description,
          options: definition.optionsDescription ?? [],
          fields: definition.fields({ all: true }).map(({ field, label, required, hint }) => ({
            field,
            label,
            required,
            ...(hint && { hint })
          }))
        });
      }
    }
    return allowed;
  },

  /* Step 1: accept the file, read its columns and suggest a mapping (status MAPPING).
     A mapping sent with the upload is applied on top of the suggestion. */
  upload: async (ctx, definition, file, { mapping: requested, ...rawOptions }) => {
    await assertMayImport(ctx, definition);
    const options = await definition.resolveOptions(ctx, rawOptions);
    const fields = definition.fields(options);
    const { headers, rows } = parseCsvTable(file.buffer, { maxRows: MAX_ROWS });
    const mapping = withoutNull({ ...suggestMapping(fields, headers), ...(requested ?? {}) });
    checkMapping(fields, headers, mapping);

    const job = await importJobRepository.create(ctx.tenantId, {
      type: definition.type,
      status: "MAPPING",
      fileName: file.originalname,
      options,
      totalRows: rows.length,
      columns: headers,
      mapping,
      sampleRows: rows.slice(0, PREVIEW_ROWS).map(cells => cells.map(cell => cell ?? "")),
      createdBy: ctx.userId
    });
    const storageKey = `${ctx.tenantId}/imports/${job.id}.csv`;
    await storage.put(storageKey, file.buffer, { contentType: "text/csv" });
    await importJobRepository.update(ctx.tenantId, job.id, { storageKey });
    return importService.getById(ctx, job.id);
  },

  /* Step 2 (optional): correct the mapping, e.g. { email: "Pupil Email" }. null unmaps a field. */
  updateMapping: async (ctx, importId, changes) => {
    const job = await loadMapping(ctx, importId);
    const fields = definitionOf(job.type).fields(job.options);
    const mapping = withoutNull({ ...job.mapping, ...changes });
    checkMapping(fields, job.columns, mapping);
    await importJobRepository.update(ctx.tenantId, importId, { mapping, $unset: { dryRun: 1 } });
    return importService.getById(ctx, importId);
  },

  /* Step 2b (optional): check every row of the file as starting would, writing nothing.
     The result is kept on the import (dryRun) until the mapping changes. */
  dryRun: async (ctx, importId) => {
    const job = await loadMapping(ctx, importId);
    const definition = definitionOf(job.type);
    const missing = missingRequired(definition.fields(job.options), job.mapping);
    if (missing.length) {
      throw unprocessable(`Map these required fields to a column first: ${missing.map(f => f.label).join(", ")}`);
    }
    const { headers, rows } = await readFile(job);
    const results = await checkRows(ctx, definition, job, parseRows(definition, job, headers, rows));
    const failedRows = results.filter(r => r.error);
    const dryRun = {
      checkedAt: new Date(),
      totalRows: results.length,
      wouldCreate: results.filter(r => r.action === "CREATE").length,
      wouldSkip: results.filter(r => r.action === "SKIP").length,
      failed: failedRows.length,
      rowErrors: failedRows
        .slice(0, MAX_RECORDED_ERRORS)
        .map(r => ({ row: r.rowNumber, message: withoutRowData(r.error) }))
    };
    await importJobRepository.update(ctx.tenantId, importId, { dryRun });
    return importService.getById(ctx, importId);
  },

  /* Step 3: every required field mapped -> queue the work (202) */
  start: async (ctx, importId, enqueue) => {
    const job = await loadMapping(ctx, importId);
    const missing = missingRequired(definitionOf(job.type).fields(job.options), job.mapping);
    if (missing.length) {
      throw unprocessable(`Map these required fields to a column first: ${missing.map(f => f.label).join(", ")}`);
    }
    if (!(await importJobRepository.transition(ctx.tenantId, importId, "MAPPING", "QUEUED"))) {
      throw conflict("This import has already been started or cancelled");
    }
    /* The preview rows served the mapping, which can no longer change */
    await importJobRepository.update(ctx.tenantId, importId, { $unset: { sampleRows: 1 } });
    await enqueue({ tenantId: ctx.tenantId, userId: ctx.userId, role: ctx.role, importId });
    return importService.getById(ctx, importId);
  },

  /* Discard an import that has not started */
  cancel: async (ctx, importId) => {
    const job = await loadMapping(ctx, importId);
    if (
      !(await importJobRepository.transition(ctx.tenantId, importId, "MAPPING", "CANCELLED", {
        finishedAt: new Date()
      }))
    ) {
      throw conflict("This import has already been started or cancelled");
    }
    await discardRowData(ctx.tenantId, job);
    return importService.getById(ctx, importId);
  },

  /* DELETE: an import still being mapped is cancelled; a finished one (completed, failed,
     cancelled) is deleted with what is left of it. One queued or running is refused. */
  remove: async (ctx, importId) => {
    const job = await findJob(ctx, importId);
    if (job.status === "MAPPING") return { cancelled: await importService.cancel(ctx, importId) };
    if (!FINISHED.includes(job.status))
      throw conflict(`This import is ${job.status.toLowerCase()}; delete it once it has finished`);
    if (job.storageKey) await storage.remove(job.storageKey).catch(() => {});
    await importJobRepository.remove(ctx.tenantId, importId);
    return { deleted: true };
  },

  /* Background job body: every row, in file order; one bad row never stops the rest. A row
     already in the school (imported before) is skipped, so running a file again adds nothing. */
  run: async ({ tenantId, userId, role, importId }) => {
    const ctx = { tenantId, userId, role };
    /* Only a queued import runs, and only once (a duplicate job finds it already PROCESSING) */
    const claimed = await importJobRepository.transition(tenantId, importId, "QUEUED", "PROCESSING", {
      startedAt: new Date(),
      processedRows: 0,
      succeeded: 0,
      skipped: 0,
      failed: 0,
      rowErrors: []
    });
    if (!claimed) return;
    const job = await importJobRepository.findById(tenantId, importId);
    const definition = definitionOf(job.type);

    try {
      const { headers, rows } = await readFile(job);
      const parsed = parseRows(definition, job, headers, rows);
      const context = await definition.load(
        ctx,
        job.options,
        parsed.filter(p => p.row).map(p => p.row)
      );

      const prepared = definition.prepare ? await definition.prepare(ctx, job.options, context) : undefined;
      const progress = { processedRows: 0, succeeded: 0, skipped: 0, failed: 0 };
      const rowErrors = [];
      const createdUserIds = [];
      const applied = [];

      /* One row, checked and written in a savepoint of the batch's transaction */
      const runRow = async entry => {
        try {
          if (entry.error) throw unprocessable(entry.error);
          const outcome = await transaction(async () => {
            const plan = await definition.check(ctx, entry.row, context, job.options, { rowNumber: entry.rowNumber });
            if (plan.action === "SKIP") return { skipped: true };
            return { result: await definition.apply(ctx, entry.row, plan, context, job.options) };
          });
          if (outcome.skipped) {
            progress.skipped++;
          } else {
            if (outcome.result?.userId) createdUserIds.push(outcome.result.userId);
            applied.push({ row: entry.row, result: outcome.result });
            progress.succeeded++;
          }
        } catch (error) {
          progress.failed++;
          if (rowErrors.length < MAX_RECORDED_ERRORS)
            rowErrors.push({ row: entry.rowNumber, message: withoutRowData(safeErrorMessage(error)) });
        }
        progress.processedRows++;
      };

      for (let i = 0; i < parsed.length; i += ROWS_PER_TRANSACTION) {
        await transaction(async () => {
          for (const entry of parsed.slice(i, i + ROWS_PER_TRANSACTION)) await runRow(entry);
        });
        await importJobRepository.update(tenantId, importId, { ...progress, rowErrors });
      }

      const finished = definition.finish ? await definition.finish(ctx, job.options, context, applied) : undefined;
      const summary = prepared || finished ? { ...prepared, ...finished } : undefined;
      await importJobRepository.update(tenantId, importId, {
        ...progress,
        rowErrors,
        ...(summary && { summary }),
        ...(createdUserIds.length && { createdUserIds }),
        status: "COMPLETED",
        finishedAt: new Date()
      });
      await publish(IMPORT_COMPLETED, { tenantId, importId, userId, type: job.type, ...progress });
    } catch (error) {
      await importJobRepository.update(tenantId, importId, {
        status: "FAILED",
        failureReason: withoutRowData(safeErrorMessage(error, "The import could not be processed")),
        finishedAt: new Date()
      });
      throw error;
    } finally {
      /* Done or failed: the file and the preview rows go; counts and row errors stay */
      await discardRowData(tenantId, job);
    }
  },

  /* Imports of the kinds the caller may run */
  list: async (ctx, { page, limit, status, type }) => {
    const allowed = [];
    for (const definition of IMPORT_DEFINITIONS)
      if (await hasPermission(ctx, IMPORT_TYPE_PERMISSIONS[definition.permission])) allowed.push(definition.type);
    const types = type ? allowed.filter(t => t === type) : allowed;
    return importJobRepository.list(ctx.tenantId, {
      page,
      limit,
      filter: { type: { $in: types }, ...(status && { status }) },
      projection: { rowErrors: 0, storageKey: 0, sampleRows: 0, createdUserIds: 0, "dryRun.rowErrors": 0 }
    });
  },

  /* While MAPPING, the answer includes the field list and a checked preview */
  getById: async (ctx, importId) => {
    const job = await findJob(ctx, importId);
    const { storageKey: _key, sampleRows: _rows, createdUserIds, ...rest } = job;
    const view = { ...rest, label: definitionOf(job.type).label, accountsCreated: createdUserIds?.length ?? 0 };
    return job.status === "MAPPING" ? { ...view, ...(await mappingView(ctx, job)) } : view;
  },

  /* Accounts a finished import created get their set-password invitations now (they were
     created without, until the school chose to send them). Accounts that already set a
     password are skipped by the invitation service. */
  sendInvitations: async (ctx, importId) => {
    const job = await findJob(ctx, importId);
    if (job.status !== "COMPLETED") throw conflict("Invitations can be sent once the import has completed");
    const ids = job.createdUserIds ?? [];
    if (!ids.length) throw unprocessable("This import created no accounts");
    const result = { invited: [], skipped: [] };
    for (let i = 0; i < ids.length; i += INVITE_BATCH) {
      /* Accounts deactivated since are left out (the invitation service refuses unknown ids) */
      const batch = (await accountService.findManyByIds(ctx, ids.slice(i, i + INVITE_BATCH))).map(a => a.id);
      if (!batch.length) continue;
      const sent = await credentialService.invite(ctx, batch);
      result.invited.push(...sent.invited);
      result.skipped.push(...sent.skipped);
    }
    await importJobRepository.update(ctx.tenantId, importId, { invitationsSentAt: new Date() });
    return { invited: result.invited.length, skipped: result.skipped };
  },

  /* The header and an example row built from the same column list (AUD-116) */
  template: (definition, today = new Date().toISOString().slice(0, 10)) =>
    [definition.template.map(([column]) => column), definition.template.map(([, sample]) => sample(today))]
      .map(row => row.map(csvQuote).join(","))
      .join("\r\n") + "\r\n"
};
