import { eq, inArray, ne, sql } from "drizzle-orm";
import { sameText } from "../../../../common/database/duplicates.js";
import { transaction } from "../../../../common/database/postgres.js";
import { conflict, notFound, unprocessable } from "../../../../common/http/errors.js";
import { accountService } from "../../../users/accounts/index.js";
import { DEFAULT_CATEGORIES } from "../../shared/constants/helpdesk.constants.js";
import { EMPLOYEES } from "../../shared/constants/helpdesk.permissions.js";
import { raiserService } from "../../shared/services/raiser.service.js";
import { helpdeskCategories as categories, helpdeskCategoryHandlers as handlers } from "../models/category.schema.js";
import { categoryHandlerRepository, categoryRepository } from "../repositories/category.repository.js";
import { plural } from "../../../../common/utils/format.util.js";

const PERSON = { columns: { id: true, firstName: true, lastName: true, role: true, isActive: true } };
const WITH = { handlers: { where: (h, { eq: equals }) => equals(h.isActive, true), with: { user: PERSON } } };

/* What a raiser needs to pick a category (never its handlers) */
const raiserView = ({ id, name, description, allowAnonymous }) => ({
  id,
  name,
  description,
  allowAnonymous
  /* SLA disabled (D-89): firstResponseHours, resolutionHours */
});

/* SLA disabled (D-89): the hours columns are kept in the table but never returned */
const view = category => {
  if (!category) return category;
  const { firstResponseHours: _first, resolutionHours: _resolution, ...rest } = category;
  return { ...rest, handlers: (category.handlers ?? []).map(h => h.user).filter(Boolean) };
};

/* Names are unique per school, ignoring case */
const assertNameFree = async (ctx, name, exceptId) => {
  const taken = await categoryRepository.findOne(
    ctx.tenantId,
    [sameText(categories.name, name), exceptId && ne(categories.id, exceptId)].filter(Boolean)
  );
  if (taken) throw conflict(`A helpdesk category named ${taken.name} already exists`);
};

/* Handlers are active employees of the school */
const assertHandlers = async (ctx, userIds) => {
  if (!userIds.length) return;
  const found = await accountService.findManyByIds(ctx, userIds);
  const employees = new Set(found.filter(u => EMPLOYEES.includes(u.role)).map(u => u.id));
  const wrong = userIds.filter(userId => !employees.has(userId));
  if (wrong.length) {
    throw unprocessable(
      `Handlers must be active staff or teachers of the school (${wrong.length} of the people chosen ${wrong.length === 1 ? "is" : "are"} not)`
    );
  }
};

/* Replaces a category's handlers with `userIds` */
const setHandlers = async (ctx, categoryId, userIds, { dbc }) => {
  const current = await categoryHandlerRepository.ofCategories(ctx.tenantId, [categoryId], { dbc });
  const keep = new Set(userIds);
  const gone = current.filter(h => !keep.has(h.userId)).map(h => h.id);
  if (gone.length) await categoryHandlerRepository.softDeleteWhere(ctx.tenantId, [inArray(handlers.id, gone)], { dbc });
  const have = new Set(current.map(h => h.userId));
  const added = userIds.filter(userId => !have.has(userId));
  if (added.length) {
    await categoryHandlerRepository.createMany(
      ctx.tenantId,
      added.map(userId => ({ categoryId, userId })),
      { dbc }
    );
  }
};

const load = async (ctx, categoryId, options) => {
  const category = await categoryRepository.findById(ctx.tenantId, categoryId, { with: WITH, ...options });
  if (!category) throw notFound("Helpdesk category");
  return view(category);
};

export const categoryService = {
  /* The school's starting categories, once: when it has never had any (the migration seeded
     schools that existed then; this covers schools created later) */
  ensureDefaults: async ctx => {
    if (await categoryRepository.countEver(ctx.tenantId)) return;
    await transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`helpdesk-defaults:${ctx.tenantId}`}, 0))`);
      if (await categoryRepository.countEver(ctx.tenantId, { dbc: tx })) return;
      await categoryRepository.createMany(
        ctx.tenantId,
        DEFAULT_CATEGORIES.map((category, index) => ({ allowAnonymous: false, ...category, sortOrder: index + 1 })),
        { dbc: tx }
      );
    });
  },

  /* Every category, disabled ones included, in the school's order, with its handlers */
  list: async ctx => {
    await categoryService.ensureDefaults(ctx);
    return (await categoryRepository.findMany(ctx.tenantId, { with: WITH })).map(view);
  },

  getById: (ctx, categoryId) => load(ctx, categoryId),

  create: async (ctx, { handlerIds = [], ...data }) => {
    await categoryService.ensureDefaults(ctx);
    await assertNameFree(ctx, data.name);
    await assertHandlers(ctx, handlerIds);
    const last = await categoryRepository.findMany(ctx.tenantId);
    const sortOrder = Math.max(0, ...last.map(c => c.sortOrder)) + 1;
    const id = await transaction(async tx => {
      const category = await categoryRepository.create(
        ctx.tenantId,
        { allowAnonymous: false, isEnabled: true, ...data, description: data.description || null, sortOrder },
        { dbc: tx }
      );
      await setHandlers(ctx, category.id, handlerIds, { dbc: tx });
      return category.id;
    });
    return load(ctx, id);
  },

  update: async (ctx, categoryId, { handlerIds, ...data }) => {
    await load(ctx, categoryId);
    if (data.name) await assertNameFree(ctx, data.name, categoryId);
    /* SLA disabled (D-89): the resolution hours had to be at least the first-response hours
    const first = data.firstResponseHours ?? existing.firstResponseHours;
    const resolution = data.resolutionHours ?? existing.resolutionHours;
    if (resolution < first) {
      throw unprocessable(
        `The resolution time (${resolution} h) must be at least the first-response time (${first} h)`
      );
    }
    */
    if (handlerIds) await assertHandlers(ctx, handlerIds);
    await transaction(async tx => {
      await categoryRepository.update(
        ctx.tenantId,
        categoryId,
        { ...data, ...(data.description !== undefined && { description: data.description || null }) },
        { dbc: tx }
      );
      if (handlerIds) await setHandlers(ctx, categoryId, handlerIds, { dbc: tx });
    });
    return load(ctx, categoryId);
  },

  /* Only a category that never had a ticket; otherwise disable it (its tickets keep it) */
  remove: async (ctx, categoryId) => {
    const category = await load(ctx, categoryId);
    const tickets = await categoryRepository.countTickets(ctx.tenantId, categoryId);
    if (tickets) {
      throw conflict(
        `${category.name} has ${plural(tickets, "ticket")}, so it can't be removed. Disable it instead: it then takes no new tickets.`
      );
    }
    await transaction(async tx => {
      await categoryHandlerRepository.softDeleteWhere(ctx.tenantId, [eq(handlers.categoryId, categoryId)], { dbc: tx });
      await categoryRepository.softDelete(ctx.tenantId, categoryId, { dbc: tx });
    });
    return category;
  },

  /* The order raisers and handlers see: categoryIds first to last (others keep theirs, after) */
  reorder: async (ctx, { categoryIds }) => {
    const all = await categoryRepository.findMany(ctx.tenantId);
    const known = new Set(all.map(c => c.id));
    const unknown = categoryIds.filter(categoryId => !known.has(categoryId));
    if (unknown.length) throw notFound("Helpdesk category");
    const rest = all.filter(c => !categoryIds.includes(c.id)).map(c => c.id);
    await transaction(async tx => {
      for (const [index, categoryId] of [...categoryIds, ...rest].entries()) {
        await categoryRepository.update(ctx.tenantId, categoryId, { sortOrder: index + 1 }, { dbc: tx });
      }
    });
    return categoryService.list(ctx);
  },

  /* For the handler picker: every active employee */
  handlerOptions: async ctx =>
    (await accountService.findByRoles(ctx, EMPLOYEES))
      .map(({ id, firstName, lastName, role }) => ({ id, firstName, lastName, role }))
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)),

  /* For raisers: the enabled categories their role may raise in */
  raisable: async ctx => {
    await categoryService.ensureDefaults(ctx);
    const group = raiserService.groupOf(ctx.role);
    const rows = await categoryRepository.findMany(ctx.tenantId, { conditions: [eq(categories.isEnabled, true)] });
    return rows.filter(c => c.raiserGroups.includes(group)).map(raiserView);
  },

  /* For tickets */
  findById: (ctx, categoryId, options) => categoryRepository.findById(ctx.tenantId, categoryId, options),

  /* For other modules (privacy requests): the category of this name, created once (last in the
     school's order) when the school does not have it; a school that renamed or disabled it
     keeps its choice */
  ensureNamed: async (ctx, { name, description, raiserGroups }) => {
    await categoryService.ensureDefaults(ctx);
    const existing = await categoryRepository.findOne(ctx.tenantId, [sameText(categories.name, name)]);
    if (existing) return existing;
    return transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`helpdesk-category:${ctx.tenantId}`}, 0))`);
      const again = await categoryRepository.findOne(ctx.tenantId, [sameText(categories.name, name)], { dbc: tx });
      if (again) return again;
      const all = await categoryRepository.findMany(ctx.tenantId, { dbc: tx });
      return categoryRepository.create(
        ctx.tenantId,
        {
          name,
          description,
          raiserGroups,
          allowAnonymous: false,
          isEnabled: true,
          sortOrder: Math.max(0, ...all.map(c => c.sortOrder)) + 1
        },
        { dbc: tx }
      );
    });
  },

  /* The category ids a user handles */
  handledBy: async (ctx, userId) => {
    const rows = await categoryHandlerRepository.ofUser(ctx.tenantId, userId);
    return [...new Set(rows.map(r => r.categoryId))];
  },

  /* The active handlers of a category: [{ id, firstName, lastName, role }] */
  handlersOf: async (ctx, categoryId) => {
    const rows = await categoryHandlerRepository.ofCategories(ctx.tenantId, [categoryId]);
    const accounts = await accountService.findManyByIds(
      ctx,
      rows.map(r => r.userId)
    );
    return accounts
      .map(({ id, firstName, lastName, role }) => ({ id, firstName, lastName, role }))
      .sort((a, b) => `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`));
  },

  isHandler: (ctx, categoryId, userId) =>
    categoryHandlerRepository.exists(ctx.tenantId, [eq(handlers.categoryId, categoryId), eq(handlers.userId, userId)])
};
