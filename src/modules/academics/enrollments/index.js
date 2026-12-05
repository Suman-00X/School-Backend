/* academics/enrollments: students' sections and roll numbers per year (the school's
   roll-number rule and renumbering), promotion */
export { default as enrollmentRoutes } from "./routes/enrollment.routes.js";
export { enrollmentService, STUDENT_LEFT } from "./services/enrollment.service.js";
export { admissionNumbers } from "./services/admissionNumber.service.js";
