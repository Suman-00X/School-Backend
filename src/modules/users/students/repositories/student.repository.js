import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { createRepository } from "../../../../common/database/repository.js";
import { students } from "../models/student.schema.js";

export const studentRepository = createRepository({ table: students, queryKey: "students" });

describeDuplicates({
  students_tenant_pen_uq: ({ pen }) => `Another student already has the PEN ${pen}`,
  students_tenant_apaar_id_uq: ({ apaarId }) => `Another student already has the APAAR id ${apaarId}`
});
