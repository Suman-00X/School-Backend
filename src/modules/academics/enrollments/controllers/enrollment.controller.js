import { createCrudController } from "../../../../common/crud/crudController.js";
import { created, ok, paginated } from "../../../../common/http/responses.js";
import { enrollmentService } from "../services/enrollment.service.js";
import { rollNumberPolicyService, rollNumberService } from "../services/rollNumber.service.js";

const RULES = { ALPHABETICAL: "alphabetically", RESULT_RANK: "by last year's result" };

const crud = createCrudController(enrollmentService, {
  singular: "Enrollment",
  plural: "Enrollments",
  idParam: "enrollmentId"
});

export const enrollmentController = {
  list: crud.list,
  update: crud.update,

  create: async (req, res) =>
    created(res, await enrollmentService.create(req.context, req.body), "Student enrolled successfully"),

  promoteSection: async (req, res) => {
    const result = await enrollmentService.promoteSection(req.context, req.body);
    const until = result.deferred
      ? `. They stay in their ${result.fromYearName} section until ${result.toYearName} becomes the current year`
      : "";
    return created(
      res,
      result,
      `Section promoted: ${result.promoted} promoted, ${result.repeated} repeating, ${result.left} ${result.deferred ? "leaving at the end of the year" : "left"}, ${result.skipped.length} skipped${until}`
    );
  },

  listPromotions: async (req, res) =>
    paginated(res, await enrollmentService.listPromotions(req.context, req.query), "Promotions retrieved successfully"),

  undoPromotion: async (req, res) => {
    const result = await enrollmentService.undoPromotion(req.context, req.params.promotionId);
    return ok(
      res,
      result,
      `Promotion undone: ${result.removed} new enrollment(s) removed, ${result.reopened} earlier enrollment(s) reopened`
    );
  },

  getPolicy: async (req, res) =>
    ok(res, await rollNumberPolicyService.get(req.context), "Enrollment policy retrieved successfully"),

  updatePolicy: async (req, res) => {
    const policy = await rollNumberPolicyService.update(req.context, req.body);
    const ages =
      req.body.ageToleranceYears === undefined
        ? ""
        : policy.ageToleranceYears === null
          ? ". Admissions no longer check the student's age"
          : `. Admissions take students of a class's usual age give or take ${policy.ageToleranceYears} year(s)`;
    const numbers = !req.body.admissionNumbers
      ? ""
      : policy.admissionNumbers.series === "CONTINUOUS"
        ? `. The next admission number is ${policy.admissionNumbers.next}`
        : ". Admission numbers restart each admitting year (ADM<yy>-<serial>)";
    return ok(res, policy, `Roll numbers will be assigned ${RULES[policy.rollNumberOrder]}${ages}${numbers}`);
  },

  /* 200 either way: an action on existing enrollments */
  assignRollNumbers: async (req, res) => {
    const result = await rollNumberService.assign(req.context, req.body);
    const { sections, students, changed } = result.totals;
    const what = `${students} student(s) in ${sections} section(s) ${RULES[result.rule]}`;
    return ok(
      res,
      result,
      result.dryRun
        ? `Preview: ${what}; ${changed} roll number(s) would change. Nothing was saved.`
        : `Roll numbers assigned: ${what}; ${changed} changed`
    );
  },

  promote: async (req, res) => {
    const enrollment = await enrollmentService.promote(req.context, req.body);
    return created(
      res,
      enrollment,
      enrollment.deferred
        ? "Student promoted; they stay in their current section until the new year becomes the current year"
        : "Student promoted successfully"
    );
  }
};
