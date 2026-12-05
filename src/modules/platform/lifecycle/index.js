/* platform/lifecycle: suspend, resume, export, delete and re-code schools (AUD-038). The same
   services back the console's endpoints and the operator scripts (scripts/*-school.js). */
export { lifecycleRoutes, tombstoneRoutes } from "./routes/lifecycle.routes.js";
export { suspensionService } from "./services/suspension.service.js";
export { exportService } from "./services/export.service.js";
export { deletionService } from "./services/deletion.service.js";
export { recodeService } from "./services/recode.service.js";
