import { describeDuplicates } from "../../../../common/database/duplicates.js";
import { createRepository } from "../../../../common/database/repository.js";
import { sealedRepository } from "../../../../common/crypto/sealedRepository.js";
import { openStudent, sealStudent } from "../../shared/utils/sensitiveFields.util.js";
import { students } from "../models/student.schema.js";

/* PEN, APAAR id, category and religion are encrypted at rest; callers see plain values */
export const studentRepository = sealedRepository(createRepository({ table: students, queryKey: "students" }), {
  seal: sealStudent,
  open: openStudent
});

/* The service checks first and names the id; these cover a race between two requests */
describeDuplicates({
  students_tenant_pen_digest_uq: () => "Another student already has this PEN",
  students_tenant_apaar_id_digest_uq: () => "Another student already has this APAAR id"
});
