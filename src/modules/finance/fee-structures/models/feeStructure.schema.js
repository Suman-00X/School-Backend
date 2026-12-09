import { relations, sql } from "drizzle-orm";
import { boolean, check, pgEnum, pgTable, text, uniqueIndex, uuid, index } from "drizzle-orm/pg-core";
import { baseColumns, money } from "../../../../common/database/columns.js";
import { academicYears } from "../../../academics/academic-years/models/index.js";
import { classes } from "../../../academics/classes/models/index.js";
import { feeHeads } from "../../fee-heads/models/feeHead.schema.js";
import { installmentPlans } from "../../installment-plans/models/installmentPlan.schema.js";
import { lateFeeRules } from "../../late-fee-rules/models/lateFeeRule.schema.js";
import { FEE_STRUCTURE_KINDS } from "../../shared/constants/finance.constants.js";

export const feeStructureKind = pgEnum("fee_structure_kind", FEE_STRUCTURE_KINDS);

/* What a class pays in an academic year (annual amounts per fee head), which
   installment plans it may be paid by, and its late-fee rule.
   classId null = applies to every class.
   TRANSPORT and HOSTEL structures have no items: each installment bills the months it covers
   at the monthly fee of the student's stop or room, under one fee head (AUD-032). */
export const feeStructures = pgTable(
  "fee_structures",
  {
    ...baseColumns(),
    academicYearId: uuid("academic_year_id")
      .notNull()
      .references(() => academicYears.id),
    classId: uuid("class_id").references(() => classes.id),
    name: text("name").notNull(),
    description: text("description"),
    kind: feeStructureKind("kind").notNull().default("CLASS"),
    /* TRANSPORT / HOSTEL: the fee head their charges are billed under */
    feeHeadId: uuid("fee_head_id").references(() => feeHeads.id),
    /* false = never charges late fees. true with no rule = the school's default rule */
    chargesLateFee: boolean("charges_late_fee").notNull().default(true),
    lateFeeRuleId: uuid("late_fee_rule_id").references(() => lateFeeRules.id)
  },
  t => [
    uniqueIndex("fee_structures_year_class_name_uq")
      .on(t.academicYearId, t.classId, sql`lower(${t.name})`)
      .where(sql`${t.isActive} = true`),
    check("fee_structures_late_fee_chk", sql`${t.chargesLateFee} OR ${t.lateFeeRuleId} IS NULL`),
    check("fee_structures_kind_head_chk", sql`(${t.kind} = 'CLASS') = (${t.feeHeadId} IS NULL)`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("fee_structures_class_idx").on(t.classId),
    index("fee_structures_fee_head_idx").on(t.feeHeadId),
    index("fee_structures_late_fee_rule_idx").on(t.lateFeeRuleId)
  ]
);

export const feeStructureItems = pgTable(
  "fee_structure_items",
  {
    ...baseColumns(),
    feeStructureId: uuid("fee_structure_id")
      .notNull()
      .references(() => feeStructures.id),
    feeHeadId: uuid("fee_head_id")
      .notNull()
      .references(() => feeHeads.id),
    amount: money("amount").notNull()
  },
  t => [
    uniqueIndex("fee_structure_items_head_uq").on(t.feeStructureId, t.feeHeadId),
    check("fee_structure_items_amount_chk", sql`${t.amount} > 0`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("fee_structure_items_fee_head_idx").on(t.feeHeadId)
  ]
);

/* The installment plans a structure can be paid by; exactly one is its default */
export const feeStructurePlans = pgTable(
  "fee_structure_plans",
  {
    ...baseColumns(),
    feeStructureId: uuid("fee_structure_id")
      .notNull()
      .references(() => feeStructures.id),
    installmentPlanId: uuid("installment_plan_id")
      .notNull()
      .references(() => installmentPlans.id),
    isDefault: boolean("is_default").notNull().default(false)
  },
  t => [
    uniqueIndex("fee_structure_plans_plan_uq").on(t.feeStructureId, t.installmentPlanId),
    uniqueIndex("fee_structure_plans_default_uq")
      .on(t.feeStructureId)
      .where(sql`${t.isDefault} = true`),
    /* Foreign keys and access paths (AUD-134, migration 0086) */
    index("fee_structure_plans_installment_plan_idx").on(t.installmentPlanId)
  ]
);

export const feeStructuresRelations = relations(feeStructures, ({ many, one }) => ({
  items: many(feeStructureItems),
  plans: many(feeStructurePlans),
  class: one(classes, { fields: [feeStructures.classId], references: [classes.id] }),
  feeHead: one(feeHeads, { fields: [feeStructures.feeHeadId], references: [feeHeads.id] }),
  lateFeeRule: one(lateFeeRules, { fields: [feeStructures.lateFeeRuleId], references: [lateFeeRules.id] })
}));

export const feeStructureItemsRelations = relations(feeStructureItems, ({ one }) => ({
  structure: one(feeStructures, { fields: [feeStructureItems.feeStructureId], references: [feeStructures.id] }),
  feeHead: one(feeHeads, { fields: [feeStructureItems.feeHeadId], references: [feeHeads.id] })
}));

export const feeStructurePlansRelations = relations(feeStructurePlans, ({ one }) => ({
  structure: one(feeStructures, { fields: [feeStructurePlans.feeStructureId], references: [feeStructures.id] }),
  plan: one(installmentPlans, { fields: [feeStructurePlans.installmentPlanId], references: [installmentPlans.id] })
}));
