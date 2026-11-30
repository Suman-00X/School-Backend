import { eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { DEFAULT_CATEGORIES, POLARITY_KINDS } from "../constants/behaviourRemark.constants.js";
import { behaviourCategories } from "../models/behaviourCategory.schema.js";
import { behaviourCategoryRepository } from "../repositories/behaviourCategory.repository.js";
import { behaviourRemarkRepository } from "../repositories/behaviourRemark.repository.js";

/* Schools whose starting categories are in place (this process) */
const seeded = new Set();

/* A new school gets the starting list on first use (existing ones got it in 0053) */
const ensureDefaults = async tenantId => {
  if (seeded.has(tenantId)) return;
  await behaviourCategoryRepository.insertDefaults(tenantId, DEFAULT_CATEGORIES);
  seeded.add(tenantId);
};

const view = (category, used = 0) => ({ ...category, active: !category.deactivatedAt, inUse: used });

const assertLabelFree = async (ctx, label, exceptId) => {
  const taken = await behaviourCategoryRepository.exists(
    ctx.tenantId,
    [
      sql`lower(${behaviourCategories.label}) = lower(${label})`,
      exceptId && ne(behaviourCategories.id, exceptId)
    ].filter(Boolean)
  );
  if (taken) throw conflict(`A behaviour category named "${label}" already exists`);
};

/* A praise-only category on a concern, or a problem-only one on an appreciation */
const assertSuits = (category, kind) => {
  if (!POLARITY_KINDS[category.polarity].includes(kind))
    throw unprocessable(
      category.polarity === "POSITIVE"
        ? `"${category.label}" is for appreciation; pick another category for a concern or an incident`
        : `"${category.label}" is for concerns and incidents; pick another category for an appreciation`
    );
};

const load = async (ctx, categoryId) => {
  const category = await behaviourCategoryRepository.findById(ctx.tenantId, categoryId);
  if (!category) throw notFound("Behaviour category");
  return category;
};

export const behaviourCategoryService = {
  /* In list order. Teachers get the active ones; management can ask for all (with use counts). */
  list: async (ctx, { includeInactive = false } = {}) => {
    await ensureDefaults(ctx.tenantId);
    const rows = await behaviourCategoryRepository.findMany(ctx.tenantId, {
      conditions: includeInactive ? [] : [isNull(behaviourCategories.deactivatedAt)]
    });
    const used = await behaviourRemarkRepository.countByCategory(
      ctx.tenantId,
      rows.map(c => c.id)
    );
    return rows.map(c => view(c, used.get(c.id) ?? 0));
  },

  /* Added at the end of the list unless sortOrder says otherwise */
  create: async (ctx, { label, description, polarity, defaultPoints, sortOrder }) => {
    await ensureDefaults(ctx.tenantId);
    await assertLabelFree(ctx, label);
    const created = await behaviourCategoryRepository.create(ctx.tenantId, {
      label,
      description: description || null,
      polarity,
      defaultPoints,
      sortOrder: sortOrder ?? (await behaviourCategoryRepository.lastSortOrder(ctx.tenantId)) + 10
    });
    return view(created);
  },

  /* Rename, describe, change points or polarity; active: false deactivates (old entries keep
     it), true brings it back */
  update: async (ctx, categoryId, { active, ...data }) => {
    const category = await load(ctx, categoryId);
    if (data.label && data.label.toLowerCase() !== category.label.toLowerCase())
      await assertLabelFree(ctx, data.label, categoryId);
    const changes = { ...data };
    if (data.description !== undefined) changes.description = data.description || null;
    if (active !== undefined) changes.deactivatedAt = active ? null : (category.deactivatedAt ?? new Date());
    await behaviourCategoryRepository.update(ctx.tenantId, categoryId, changes);
    const used = await behaviourRemarkRepository.countByCategory(ctx.tenantId, [categoryId]);
    return view(await load(ctx, categoryId), used.get(categoryId) ?? 0);
  },

  /* The whole list in its new order (ids not listed keep their place after these) */
  reorder: async (ctx, categoryIds) => {
    const rows = await behaviourCategoryRepository.findMany(ctx.tenantId, {
      conditions: [inArray(behaviourCategories.id, categoryIds)]
    });
    if (rows.length !== categoryIds.length) throw unprocessable("categoryIds include a category that does not exist");
    await Promise.all(
      categoryIds.map((id, index) =>
        behaviourCategoryRepository.update(ctx.tenantId, id, { sortOrder: (index + 1) * 10 })
      )
    );
    return behaviourCategoryService.list(ctx, { includeInactive: true });
  },

  /* Only a category no entry uses; one in use is deactivated instead */
  remove: async (ctx, categoryId) => {
    const category = await load(ctx, categoryId);
    const used = (await behaviourRemarkRepository.countByCategory(ctx.tenantId, [categoryId])).get(categoryId) ?? 0;
    if (used)
      throw conflict(
        `"${category.label}" is used by ${used} ${used === 1 ? "entry" : "entries"}; deactivate it instead, so they keep their category`
      );
    await behaviourCategoryRepository.softDelete(ctx.tenantId, categoryId);
  },

  /* ---------- For remarks ---------- */

  /* A category a new or changed entry may use: active, and suited to the kind */
  forEntry: async (ctx, categoryId, kind) => {
    await ensureDefaults(ctx.tenantId);
    const category = await behaviourCategoryRepository.findOne(ctx.tenantId, [eq(behaviourCategories.id, categoryId)]);
    if (!category) throw unprocessable("categoryId does not refer to a behaviour category");
    if (category.deactivatedAt) throw unprocessable(`"${category.label}" is no longer in use; pick another category`);
    assertSuits(category, kind);
    return category;
  },

  findById: (ctx, categoryId) => behaviourCategoryRepository.findById(ctx.tenantId, categoryId),

  assertSuits
};
