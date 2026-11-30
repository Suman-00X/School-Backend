import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { and, asc, desc, eq, ne, or } from "drizzle-orm";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { db } from "../../../../common/database/postgres.js";
/* The tables only: exams and result policies themselves import grading */
import { exams } from "../../exams/models/exam.schema.js";
import { resultPolicies } from "../../result-policies/models/resultPolicy.schema.js";
import { gradeBands, gradeScales } from "../models/gradeScale.schema.js";

export const gradeScaleRepository = {
  ...createRepository({
    table: gradeScales,
    queryKey: "gradeScales",
    orderBy: [desc(gradeScales.isDefault), asc(gradeScales.name)]
  }),

  /* What uses a scale: exams (any year) and result policies -> { exams, policies } (names) */
  usage: async (tenantId, scaleId, { dbc = db } = {}) => {
    const [examRows, policyRows] = await Promise.all([
      dbc
        .select({ name: exams.examName })
        .from(exams)
        .where(scoped(exams, tenantId, eq(exams.gradeScaleId, scaleId)))
        .orderBy(asc(exams.examName)),
      dbc
        .select({ name: resultPolicies.name })
        .from(resultPolicies)
        .where(
          scoped(
            resultPolicies,
            tenantId,
            or(eq(resultPolicies.gradeScaleId, scaleId), eq(resultPolicies.coScholasticScaleId, scaleId))
          )
        )
        .orderBy(asc(resultPolicies.name))
    ]);
    return { exams: examRows.map(row => row.name), policies: policyRows.map(row => row.name) };
  },

  clearDefault: (tenantId, exceptId, { dbc = db } = {}) =>
    dbc
      .update(gradeScales)
      .set({ isDefault: false })
      .where(
        and(
          eq(gradeScales.tenantId, tenantId),
          eq(gradeScales.isDefault, true),
          exceptId ? ne(gradeScales.id, exceptId) : undefined
        )
      )
};

export const gradeBandRepository = {
  ...createRepository({ table: gradeBands, queryKey: "gradeBands", orderBy: asc(gradeBands.minPercent) }),

  /* Bands belong to their scale and are replaced as a set */
  replaceForScale: async (tenantId, gradeScaleId, bands, { dbc = db } = {}) => {
    await dbc
      .delete(gradeBands)
      .where(and(eq(gradeBands.tenantId, tenantId), eq(gradeBands.gradeScaleId, gradeScaleId)));
    return dbc
      .insert(gradeBands)
      .values(bands.map((band, index) => ({ ...band, gradeScaleId, tenantId, sortOrder: index })))
      .returning();
  }
};

describeDuplicates({
  grade_scales_tenant_name_uq: ({ name }) => `A grade scale named ${name} already exists`,
  grade_bands_scale_grade_uq: ({ grade }) => `Grade ${grade} appears more than once in this scale`
});
