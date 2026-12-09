import { z } from "../../../../common/validation/zod.js";
import { named, wire } from "../../../../common/openapi/responses.js";
import { HOME_COUNT_KEYS } from "../services/homeCounts.service.js";

/* What GET /api/v1/me/home-counts answers (AUD-155): each count is the total of a list the
   caller may read, under the same filters; a count the caller may not see is left out. */
export const HomeCounts = named(
  "HomeCounts",
  z.object({
    /* The year the year-bound counts are for (X-Academic-Year-Id, else the current one); null: none */
    academicYearId: wire.id().nullable(),
    /* The school's today (payments today) */
    today: wire.date(),
    counts: z.object(Object.fromEntries(HOME_COUNT_KEYS.map(key => [key, z.number().int().optional()])))
  })
);

export const homeResponses = { counts: HomeCounts };
