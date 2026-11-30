import { createRepository } from "../../../../common/database/repository.js";
import { retentionPurgeRuns } from "../models/purgeRun.schema.js";

export const purgeRunRepository = createRepository({ table: retentionPurgeRuns, queryKey: "retentionPurgeRuns" });
