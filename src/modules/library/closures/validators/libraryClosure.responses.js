import { z } from "../../../../common/validation/zod.js";
import { named, tableRow } from "../../../../common/openapi/responses.js";
import { libraryClosures } from "../models/libraryClosure.schema.js";

/* What /api/v1/library/closures answers (AUD-174): days the library is shut (no late fines) */
export const LibraryClosure = named("LibraryClosure", tableRow(libraryClosures));

export const libraryClosureResponses = { one: LibraryClosure, many: z.array(LibraryClosure) };
