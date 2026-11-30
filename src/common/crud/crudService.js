import { sortOrder } from "../database/sorting.js";
import { notFound } from "../http/errors.js";

/* Standard service over a repository. Modules spread it and add their own logic:

     const base = createCrudService(classRepository, { entity: "Class" });
     export const classService = { ...base, createMany: ... };

   Every method takes the request context first ({ tenantId, userId, role, ... }).
   sorts: { field: column or SQL } for ?sort= (the validator allowlists the same fields). */
export const createCrudService = (repository, { entity, with: relations, sorts = {} } = {}) => ({
  list: (ctx, { page, limit, sort } = {}, conditions = []) =>
    repository.list(ctx.tenantId, { page, limit, conditions, with: relations, orderBy: sortOrder(sort, sorts) }),

  getById: async (ctx, id) => {
    const row = await repository.findById(ctx.tenantId, id, { with: relations });
    if (!row) throw notFound(entity);
    return row;
  },

  create: (ctx, data) => repository.create(ctx.tenantId, data),

  createMany: (ctx, items) => repository.createMany(ctx.tenantId, items),

  /* expectedVersion: the record's updatedAt as the client read it (If-Match); 409 when it changed */
  update: async (ctx, id, data, { expectedVersion } = {}) => {
    const row = await repository.update(ctx.tenantId, id, data, { expectedVersion });
    if (!row) throw notFound(entity);
    return row;
  },

  remove: async (ctx, id) => {
    const row = await repository.softDelete(ctx.tenantId, id);
    if (!row) throw notFound(entity);
    return row;
  }
});
