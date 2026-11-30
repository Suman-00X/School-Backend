import { addAdmissionStep } from "../../users/students/index.js";
import { consentService } from "./services/consent.service.js";

/* privacy/consents: parents' consents per child and purpose, and their withdrawal */
export { default as consentRoutes } from "./routes/consent.routes.js";
export { consentService } from "./services/consent.service.js";

/* The consents on the admission form are recorded in the admission's transaction */
addAdmissionStep(consentService.recordAtAdmission);
