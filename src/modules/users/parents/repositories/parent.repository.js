import { createRepository } from "../../../../common/database/repository.js";
import { sealedRepository } from "../../../../common/crypto/sealedRepository.js";
import { openParent, sealParent } from "../../shared/utils/sensitiveFields.util.js";
import { parents } from "../models/parent.schema.js";

/* The annual income is encrypted at rest; callers see the plain amount */
export const parentRepository = sealedRepository(createRepository({ table: parents, queryKey: "parents" }), {
  seal: sealParent,
  open: openParent
});
