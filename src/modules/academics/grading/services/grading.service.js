import { asc, eq } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { GRADE_SCALE_TEMPLATES } from "../../shared/constants/gradeScaleTemplates.constants.js";
import { gradeBands, gradeScales } from "../models/gradeScale.schema.js";
import { gradeBandRepository, gradeScaleRepository } from "../repositories/gradeScale.repository.js";

const withBands = { bands: { orderBy: [asc(gradeBands.minPercent)] } };

/* "Mid Term", "Mid Term and Final", "Mid Term, Final and 3 more" */
const listNames = names => {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
};

/* Bands must tile 0–100 exactly: sorted, starting at 0, each starting where
   the previous ended, the last ending at 100 */
const assertBandsCover = bands => {
  const sorted = [...bands].sort((a, b) => a.minPercent - b.minPercent);
  if (sorted[0].minPercent !== 0) throw unprocessable("The lowest band must start at 0%");
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].minPercent < sorted[i - 1].maxPercent) {
      throw unprocessable(
        `Bands must not overlap: ${sorted[i - 1].grade} ends at ${sorted[i - 1].maxPercent}% but ${sorted[i].grade} starts at ${sorted[i].minPercent}%`
      );
    }
    if (sorted[i].minPercent !== sorted[i - 1].maxPercent) {
      throw unprocessable(
        `Bands must be contiguous: ${sorted[i - 1].grade} ends at ${sorted[i - 1].maxPercent}% but ${sorted[i].grade} starts at ${sorted[i].minPercent}%`
      );
    }
  }
  if (sorted.at(-1).maxPercent !== 100) throw unprocessable("The highest band must end at 100%");
  return sorted;
};

/* [min, max), except that 100% falls in the top band */
const bandFor = (bands, percentage) =>
  bands.find(
    band =>
      percentage >= band.minPercent && (percentage < band.maxPercent || (band.maxPercent === 100 && percentage === 100))
  ) ?? null;

export const gradingService = {
  list: (ctx, { page, limit }) => gradeScaleRepository.list(ctx.tenantId, { page, limit, with: withBands }),

  getById: async (ctx, scaleId) => {
    const scale = await gradeScaleRepository.findById(ctx.tenantId, scaleId, { with: withBands });
    if (!scale) throw notFound("Grade scale");
    return scale;
  },

  /* Ready-made scales a school can copy */
  templates: () => Object.entries(GRADE_SCALE_TEMPLATES).map(([key, template]) => ({ key, ...template })),

  /* From explicit bands, or a copy of a template ({ templateKey }) */
  create: (ctx, { bands, templateKey, ...data }) => {
    const template = templateKey && GRADE_SCALE_TEMPLATES[templateKey];
    if (template) {
      bands = template.bands;
      data = { name: template.name, description: template.description, ...data };
    }
    const sorted = assertBandsCover(bands);
    return transaction(async tx => {
      if (data.isDefault) await gradeScaleRepository.clearDefault(ctx.tenantId, null, { dbc: tx });
      const scale = await gradeScaleRepository.create(ctx.tenantId, data, { dbc: tx });
      const created = await gradeBandRepository.replaceForScale(ctx.tenantId, scale.id, sorted, { dbc: tx });
      return { ...scale, bands: created };
    });
  },

  update: async (ctx, scaleId, { bands, ...data }) => {
    const sorted = bands && assertBandsCover(bands);
    await transaction(async tx => {
      const scale = await gradeScaleRepository.findById(ctx.tenantId, scaleId, { dbc: tx });
      if (!scale) throw notFound("Grade scale");
      if (data.isDefault) await gradeScaleRepository.clearDefault(ctx.tenantId, scaleId, { dbc: tx });
      await gradeScaleRepository.update(ctx.tenantId, scaleId, data, { dbc: tx });
      if (sorted) await gradeBandRepository.replaceForScale(ctx.tenantId, scaleId, sorted, { dbc: tx });
    });
    return gradingService.getById(ctx, scaleId);
  },

  /* Refused while an exam or a result policy uses the scale (their grades come from it) */
  remove: async (ctx, scaleId) => {
    const scale = await gradingService.getById(ctx, scaleId);
    const { exams, policies } = await gradeScaleRepository.usage(ctx.tenantId, scaleId);
    if (exams.length || policies.length) {
      const users = [
        exams.length && `${exams.length === 1 ? "the exam" : "the exams"} ${listNames(exams)}`,
        policies.length &&
          `${policies.length === 1 ? "the result policy" : "the result policies"} ${listNames(policies)}`
      ].filter(Boolean);
      throw conflict(`${scale.name} is used by ${users.join(" and ")}. Pick another scale there before removing it.`);
    }
    const row = await gradeScaleRepository.softDelete(ctx.tenantId, scaleId);
    if (!row) throw notFound("Grade scale");
    return row;
  },

  /* For other submodules */

  /* The scale for an exam: its own, else the school default, else null */
  resolveScale: async (ctx, gradeScaleId) => {
    const scale = gradeScaleId
      ? await gradeScaleRepository.findById(ctx.tenantId, gradeScaleId, { with: withBands })
      : await gradeScaleRepository.findOne(ctx.tenantId, [eq(gradeScales.isDefault, true)], { with: withBands });
    return scale ?? null;
  },

  exists: (ctx, gradeScaleId) => gradeScaleRepository.exists(ctx.tenantId, [eq(gradeScales.id, gradeScaleId)]),

  /* The lowest percentage that earns a passing grade (null: every band passes or no scale) */
  lowestPassingPercent: scale => {
    if (!scale?.bands?.some(band => !band.isPassing)) return null;
    const passing = scale.bands.filter(band => band.isPassing).map(band => band.minPercent);
    return passing.length ? Math.min(...passing) : 100;
  },

  /* The band a recorded grade belongs to (descriptors for grade-only subjects) */
  bandForGrade: (scale, grade) =>
    scale?.bands?.find(band => band.grade.toUpperCase() === String(grade ?? "").toUpperCase()) ?? null,

  /* -> { grade, gradePoint, remark, isPassing } or null. The band is looked up on the exact
     percentage, as the result engine decides pass/fail (AR-INT3-1): 32.997% is below 33%.
     Only binary-float noise is rounded away (9 decimals), so 26.4 of 80 is still 33%. */
  gradeFor: (scale, percentage) => {
    if (!scale || percentage === null || percentage === undefined) return null;
    const band = bandFor(scale.bands, Math.round(percentage * 1e9) / 1e9);
    return band
      ? { grade: band.grade, gradePoint: band.gradePoint, remark: band.remark, isPassing: band.isPassing }
      : null;
  }
};
