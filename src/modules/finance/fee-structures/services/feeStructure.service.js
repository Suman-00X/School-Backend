import { asc, eq, isNull, or, sql } from "drizzle-orm";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { sum } from "../../../../common/money/money.js";
import { academicYearService } from "../../../academics/academic-years/index.js";
import { classService } from "../../../academics/classes/index.js";
import { feeHeadService } from "../../fee-heads/index.js";
import { installmentPlanService } from "../../installment-plans/index.js";
import { invoiceService } from "../../invoices/index.js";
import { lateFeeRuleService } from "../../late-fee-rules/index.js";
import { planInstallments } from "../../installment-plans/models/installmentPlan.schema.js";
import { feeStructures } from "../models/feeStructure.schema.js";
import { feeStructureRepository } from "../repositories/feeStructure.repository.js";

const withChildren = {
  items: { with: { feeHead: { columns: { id: true, name: true, code: true } } } },
  plans: {
    with: {
      plan: {
        columns: { id: true, name: true, academicYearId: true },
        with: { installments: { orderBy: [asc(planInstallments.sequence)] } }
      }
    }
  },
  class: { columns: { id: true, className: true } },
  feeHead: { columns: { id: true, name: true, code: true } },
  lateFeeRule: { columns: { id: true, name: true } }
};

/* Offered plans (default first) with their installments, and the annual total */
/* (TRANSPORT and HOSTEL structures have no annual total: the stop or room sets each month's amount) */
const view = ({ plans, ...structure }) => ({
  ...structure,
  totalAmount: structure.kind === "CLASS" ? sum(structure.items.map(item => item.amount)) : null,
  defaultInstallmentPlanId: plans.find(p => p.isDefault)?.installmentPlanId ?? null,
  installmentPlans: plans
    .map(p => ({ ...p.plan, isDefault: p.isDefault }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name))
});

/* inUse: invoices have been issued from it, so its items are frozen and it cannot be removed */
const withUsage = async (ctx, structures) => {
  const used = await invoiceService.structuresWithInvoices(
    ctx,
    structures.map(structure => structure.id)
  );
  return structures.map(structure => ({ ...structure, inUse: used.has(structure.id) }));
};

const checkReferences = async (ctx, { classId, items, feeHeadId, lateFeeRuleId }) => {
  if (classId && !(await classService.exists(ctx, classId)))
    throw unprocessable("classId does not refer to an existing class");
  if (feeHeadId && !(await feeHeadService.allExist(ctx, [feeHeadId]))) {
    throw unprocessable("feeHeadId does not refer to an existing fee head");
  }
  if (
    items &&
    !(await feeHeadService.allExist(
      ctx,
      items.map(i => i.feeHeadId)
    ))
  ) {
    throw unprocessable("One or more items reference a fee head that does not exist");
  }
  if (lateFeeRuleId && !(await lateFeeRuleService.exists(ctx, lateFeeRuleId))) {
    throw unprocessable("lateFeeRuleId does not refer to an existing late fee rule");
  }
};

/* The offered plans must be plans of the structure's year; one of them is the default */
const planRows = async (ctx, academicYear, installmentPlanIds, defaultInstallmentPlanId) => {
  const plans = await installmentPlanService.findManyByIds(ctx, installmentPlanIds);
  if (plans.length !== installmentPlanIds.length || plans.some(p => p.academicYearId !== academicYear.id)) {
    throw unprocessable(`installmentPlanIds must refer to installment plans of ${academicYear.yearName}`);
  }
  if (!installmentPlanIds.includes(defaultInstallmentPlanId)) {
    throw unprocessable("defaultInstallmentPlanId must be one of the structure's installment plans");
  }
  return installmentPlanIds.map(installmentPlanId => ({
    installmentPlanId,
    isDefault: installmentPlanId === defaultInstallmentPlanId
  }));
};

/* chargesLateFee false never has a rule */
const lateFeeFields = ({ chargesLateFee, lateFeeRuleId }) => {
  if (chargesLateFee === false && lateFeeRuleId) {
    throw unprocessable("A structure that charges no late fee cannot have a late fee rule");
  }
  return chargesLateFee === false ? { chargesLateFee, lateFeeRuleId: null } : { chargesLateFee, lateFeeRuleId };
};

/* A TRANSPORT or HOSTEL structure bills every rider or resident of its year, so a second one
   would bill them all twice: a year has at most one of each kind (CLASS structures are per
   class and may be many). Serialised per school, year and kind (advisory lock), so two
   requests cannot both pass the check. */
const assertOnlyUsageStructure = async (ctx, { kind, academicYear }, { dbc }) => {
  if (kind === "CLASS") return;
  await dbc.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`fee-structures:${ctx.tenantId}:${academicYear.id}:${kind}`}, 0))`
  );
  const existing = await feeStructureRepository.findOne(
    ctx.tenantId,
    [eq(feeStructures.academicYearId, academicYear.id), eq(feeStructures.kind, kind)],
    { dbc }
  );
  if (existing) {
    const [what, who] = kind === "TRANSPORT" ? ["transport", "rider"] : ["hostel", "resident"];
    throw conflict(
      `${academicYear.yearName} already has a ${what} fee structure (${existing.name}). It bills every ${who} ` +
        "by month, so a second one would bill them twice; edit or remove that one instead"
    );
  }
};

export const feeStructureService = {
  /* Year-scoped */
  list: async (ctx, { page, limit, classId, kind }) => {
    const result = await feeStructureRepository.list(ctx.tenantId, {
      page,
      limit,
      conditions: [
        eq(feeStructures.academicYearId, ctx.academicYearId),
        classId && eq(feeStructures.classId, classId),
        kind && eq(feeStructures.kind, kind)
      ].filter(Boolean),
      with: withChildren
    });
    return { ...result, rows: await withUsage(ctx, result.rows.map(view)) };
  },

  getById: async (ctx, structureId) => {
    const structure = await feeStructureRepository.findById(ctx.tenantId, structureId, { with: withChildren });
    if (!structure) throw notFound("Fee structure");
    return (await withUsage(ctx, [view(structure)]))[0];
  },

  create: async (ctx, { items, installmentPlanIds, defaultInstallmentPlanId, ...data }) => {
    await academicYearService.assertWritable(ctx, ctx.academicYearId, "its fee structures");
    const plans = await planRows(ctx, ctx.academicYear, installmentPlanIds, defaultInstallmentPlanId);
    await checkReferences(ctx, {
      classId: data.classId,
      items,
      feeHeadId: data.feeHeadId,
      lateFeeRuleId: data.lateFeeRuleId
    });
    const id = await transaction(async tx => {
      await assertOnlyUsageStructure(ctx, { kind: data.kind, academicYear: ctx.academicYear }, { dbc: tx });
      const structure = await feeStructureRepository.create(
        ctx.tenantId,
        { ...data, ...lateFeeFields(data), academicYearId: ctx.academicYearId },
        { dbc: tx }
      );
      await feeStructureRepository.replaceChildren(ctx.tenantId, structure.id, { items, plans }, { dbc: tx });
      return structure.id;
    });
    return feeStructureService.getById(ctx, id);
  },

  /* Amounts are frozen once invoices exist. Plans can be added, and the default
     changed, but a plan with live invoices from this structure stays offered. */
  update: async (
    ctx,
    structureId,
    { items, installmentPlanIds, defaultInstallmentPlanId, ...data },
    { expectedVersion } = {}
  ) => {
    const existing = await feeStructureService.getById(ctx, structureId);
    await academicYearService.assertWritable(ctx, existing.academicYearId, "its fee structures");
    if (items && existing.kind !== "CLASS") {
      throw unprocessable(`A ${existing.kind} structure has no items: the stop or room sets the amount`);
    }
    if (data.feeHeadId && existing.kind === "CLASS") {
      throw unprocessable("A CLASS structure bills its items' fee heads; feeHeadId is for TRANSPORT and HOSTEL ones");
    }
    if ((items || data.feeHeadId) && (await invoiceService.existsForStructure(ctx, structureId))) {
      throw conflict("Invoices have been issued from this structure; its items can no longer change");
    }

    let plans;
    if (installmentPlanIds || defaultInstallmentPlanId) {
      const ids = installmentPlanIds ?? existing.installmentPlans.map(p => p.id);
      for (const removed of existing.installmentPlans.filter(p => !ids.includes(p.id))) {
        if (await invoiceService.existsForStructurePlan(ctx, structureId, removed.id)) {
          throw conflict(
            `Invoices have been issued under the ${removed.name} plan from this structure; it must stay offered`
          );
        }
      }
      const year = await academicYearService.findById(ctx, existing.academicYearId);
      plans = await planRows(ctx, year, ids, defaultInstallmentPlanId ?? existing.defaultInstallmentPlanId);
    }
    await checkReferences(ctx, { items, feeHeadId: data.feeHeadId, lateFeeRuleId: data.lateFeeRuleId });
    const lateFee =
      "chargesLateFee" in data || "lateFeeRuleId" in data
        ? lateFeeFields({
            chargesLateFee: data.chargesLateFee ?? existing.chargesLateFee,
            lateFeeRuleId: "lateFeeRuleId" in data ? data.lateFeeRuleId : existing.lateFeeRuleId
          })
        : {};

    /* touch: a change of items or plans alone is a new version of the structure too */
    await transaction(async tx => {
      await feeStructureRepository.update(
        ctx.tenantId,
        structureId,
        { ...data, ...lateFee },
        { dbc: tx, expectedVersion, touch: true }
      );
      await feeStructureRepository.replaceChildren(ctx.tenantId, structureId, { items, plans }, { dbc: tx });
    });
    return feeStructureService.getById(ctx, structureId);
  },

  remove: async (ctx, structureId) => {
    const structure = await feeStructureService.getById(ctx, structureId);
    await academicYearService.assertWritable(ctx, structure.academicYearId, "its fee structures");
    if (await invoiceService.existsForStructure(ctx, structureId)) {
      throw conflict("Invoices have been issued from this structure; cancel them before removing it");
    }
    return feeStructureRepository.softDelete(ctx.tenantId, structureId);
  },

  /* For other submodules */

  /* Structures of a year that apply to a class (its own and the all-classes ones) */
  forClass: async (ctx, academicYearId, classId) =>
    (
      await feeStructureRepository.findMany(ctx.tenantId, {
        conditions: [
          eq(feeStructures.academicYearId, academicYearId),
          or(eq(feeStructures.classId, classId), isNull(feeStructures.classId))
        ],
        with: withChildren
      })
    ).map(view),

  offeringPlan: (ctx, installmentPlanId) => feeStructureRepository.offeringPlan(ctx.tenantId, installmentPlanId),

  usingLateFeeRule: (ctx, lateFeeRuleId) =>
    feeStructureRepository.findMany(ctx.tenantId, { conditions: [eq(feeStructures.lateFeeRuleId, lateFeeRuleId)] })
};
