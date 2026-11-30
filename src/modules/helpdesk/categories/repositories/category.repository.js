import { asc, eq, inArray } from "drizzle-orm";
import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { db } from "../../../../common/database/postgres.js";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { helpdeskTickets as tickets } from "../../tickets/models/ticket.schema.js";
import { helpdeskCategories as categories, helpdeskCategoryHandlers as handlers } from "../models/category.schema.js";

const base = createRepository({
  table: categories,
  queryKey: "helpdeskCategories",
  orderBy: [asc(categories.sortOrder), asc(categories.name)]
});
const handlerBase = createRepository({ table: handlers, queryKey: "helpdeskCategoryHandlers" });

export const categoryRepository = {
  ...base,

  /* Every category row the school ever had, removed ones included (are the defaults due?) */
  countEver: (tenantId, { dbc = db } = {}) => dbc.$count(categories, eq(categories.tenantId, tenantId)),

  /* Tickets filed under a category, in any status */
  countTickets: (tenantId, categoryId, { dbc = db } = {}) =>
    dbc.$count(tickets, scoped(tickets, tenantId, eq(tickets.categoryId, categoryId)))
};

export const categoryHandlerRepository = {
  ...handlerBase,

  ofCategories: (tenantId, categoryIds, { dbc } = {}) =>
    categoryIds.length
      ? handlerBase.findMany(tenantId, { conditions: [inArray(handlers.categoryId, categoryIds)], dbc })
      : [],

  ofUser: (tenantId, userId, { dbc } = {}) =>
    handlerBase.findMany(tenantId, { conditions: [eq(handlers.userId, userId)], dbc })
};

describeDuplicates({
  helpdesk_categories_tenant_name_uq: ({ name }) => `A helpdesk category named ${name} already exists`
});
