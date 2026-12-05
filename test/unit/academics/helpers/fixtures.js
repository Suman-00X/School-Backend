/* Shared fixtures for the academics unit tests: grade scales from the ready-made templates
   (the bands a school copies), and the isolated import of the grading service. */
import { GRADE_SCALE_TEMPLATES } from "../../../../src/modules/academics/shared/constants/gradeScaleTemplates.constants.js";

export const scaleOf = key => ({
  id: key,
  name: GRADE_SCALE_TEMPLATES[key].name,
  bands: GRADE_SCALE_TEMPLATES[key].bands
});

/* CBSE A1..E2: 33% to pass, E1/E2 failing */
export const CBSE = scaleOf("CBSE_9_POINT");
/* A/B/C descriptors for co-scholastic areas */
export const CO_SCHOLASTIC = scaleOf("CBSE_CO_SCHOLASTIC");

/* grading.service.js keeps only its templates; the rest (database, repositories) is inert */
export const GRADING_SERVICE = "src/modules/academics/grading/services/grading.service.js";
export const GRADING_FILES = { [GRADING_SERVICE]: ["../../shared/constants/gradeScaleTemplates.constants.js"] };
export const GRADING_REDIRECT = { "src/modules/academics/grading/index.js": GRADING_SERVICE };
