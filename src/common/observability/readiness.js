import { gauge } from "./metrics.js";

/* school_ready: 1 when the process would answer GET /ready with 200, 0 when not. The API
   evaluates its readiness checks at every scrape (app.js), the worker its own (probeServer.js),
   so the value is current even where nothing else calls /ready. Absent before the first scrape. */
let ready;
gauge("ready", "Whether this process is ready to serve (1) or not (0), evaluated at each scrape", () => ready);

export const recordReadiness = value => {
  ready = value ? 1 : 0;
};
