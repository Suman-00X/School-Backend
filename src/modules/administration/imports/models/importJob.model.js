import mongoose from "mongoose";
import { tenantModel } from "../../../../common/database/mongo.js";

/* What a school can move in from its old system (AUD-031); each has a definition in definitions/ */
export const IMPORT_TYPES = ["STUDENTS", "STAFF", "FEE_BALANCES", "PAST_PAYMENTS", "LIBRARY_BOOKS", "INVENTORY_STOCK"];
/* MAPPING: uploaded, waiting for the user to confirm which column is which field */
export const IMPORT_STATUSES = ["MAPPING", "QUEUED", "PROCESSING", "COMPLETED", "FAILED", "CANCELLED"];
export const PREVIEW_ROWS = 20;
export const MAX_RECORDED_ERRORS = 1000;

/* A bulk import and its progress. Per-row errors are kept for the report. */
const importJobSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true },
    type: { type: String, enum: IMPORT_TYPES, required: true },
    status: { type: String, enum: IMPORT_STATUSES, default: "MAPPING" },
    fileName: { type: String },
    storageKey: { type: String },
    options: { type: Object, default: {} },
    /* The sheet's header row as written, the confirmed field -> column mapping,
       and the first rows for the mapping preview */
    columns: [String],
    mapping: { type: Object, default: {} },
    sampleRows: { type: [[String]], default: [] },
    totalRows: { type: Number, default: 0 },
    processedRows: { type: Number, default: 0 },
    succeeded: { type: Number, default: 0 },
    /* Rows already in the school (imported before): left alone, so running a file again adds nothing */
    skipped: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    rowErrors: [{ _id: false, row: Number, message: String }],
    /* The last dry run while MAPPING: what starting would do, nothing written
       ({ checkedAt, totalRows, wouldCreate, wouldSkip, failed, rowErrors }) */
    dryRun: { type: Object },
    /* What the finished import did beyond the counts (the admission-number series it continued,
       the amount of opening balances posted…), for its report */
    summary: { type: Object },
    /* Accounts the import created (ids only), for sending their invitations when the school chooses */
    createdUserIds: { type: [String], default: undefined },
    invitationsSentAt: { type: Date },
    failureReason: { type: String },
    createdBy: { type: String, required: true },
    startedAt: { type: Date },
    finishedAt: { type: Date }
  },
  { timestamps: true }
);

importJobSchema.index({ tenantId: 1, createdAt: -1 });

export const ImportJob = tenantModel("ImportJob", importJobSchema);
