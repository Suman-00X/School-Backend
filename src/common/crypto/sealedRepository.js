/* A repository (createRepository) whose sensitive columns are encrypted at rest: every write
   goes through `seal` (values as the caller has them -> values as stored) and every row read
   back through `open` (stored -> plain). Callers keep using plain values.

     export const studentRepository = sealedRepository(createRepository({ ... }), { seal, open });

   Only the repository's own methods are covered: raw SQL elsewhere that reads these columns
   must open them itself (the owning module exports its `open`). */
export const sealedRepository = (repository, { seal, open }) => {
  const one = async promise => {
    const row = await promise;
    return row ? open(row) : row;
  };
  const many = async promise => (await promise).map(open);
  return {
    ...repository,
    findById: (...args) => one(repository.findById(...args)),
    findOne: (...args) => one(repository.findOne(...args)),
    findMany: (...args) => many(repository.findMany(...args)),
    list: async (...args) => {
      const page = await repository.list(...args);
      return { ...page, rows: page.rows.map(open) };
    },
    create: (tenantId, values, options) => one(repository.create(tenantId, seal(values), options)),
    createMany: (tenantId, items, options) => many(repository.createMany(tenantId, items.map(seal), options)),
    update: async (tenantId, id, values, options) => {
      try {
        return await one(repository.update(tenantId, id, seal(values), options));
      } catch (error) {
        /* A version conflict (409) carries the current row: plain, as callers see rows */
        for (const detail of error.details ?? []) if (detail?.current) detail.current = open(detail.current);
        throw error;
      }
    },
    softDelete: (...args) => one(repository.softDelete(...args)),
    softDeleteWhere: (...args) => many(repository.softDeleteWhere(...args))
  };
};
