/* users/admissions: admitting a student (account, profile, parents and links, the first
   enrollment, and the steps other modules add) in one transaction. POST /users/students. */
export { admissionService, addAdmissionStep } from "./services/admission.service.js";
