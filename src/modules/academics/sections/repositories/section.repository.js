import { asc, eq } from "drizzle-orm";
import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { createRepository, scoped } from "../../../../common/database/repository.js";
import { sections } from "../models/section.schema.js";

const base = createRepository({
  table: sections,
  queryKey: "sections",
  orderBy: [asc(sections.classId), asc(sections.sectionName)]
});

export const sectionRepository = {
  ...base,

  /* The section row, locked (FOR UPDATE) for the rest of the transaction, or null */
  lockById: async (tenantId, sectionId, { dbc }) => {
    const [row] = await dbc
      .select()
      .from(sections)
      .where(scoped(sections, tenantId, eq(sections.id, sectionId)))
      .for("update");
    return row ?? null;
  }
};

describeDuplicates({
  sections_year_class_name_uq: ({ sectionName }) =>
    `Section ${sectionName} already exists in this class for this academic year`
});
