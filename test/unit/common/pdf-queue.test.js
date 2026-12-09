/* HTML-to-PDF wait queue (AUD-083): with every slot taken and PDF_MAX_WAITING already
   waiting, a render is refused at once with 503 "busy" (Retry-After) instead of queueing.
   A stand-in "browser" that stays up a moment and exits holds the one slot.

     node --test test/unit/common/pdf-queue.test.js */
import "./offline-env.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-queue-"));
const fakeBrowser = path.join(dir, "browser.sh");
fs.writeFileSync(fakeBrowser, "#!/bin/sh\nsleep 1\n", { mode: 0o755 });
process.env.PDF_BROWSER_PATH = fakeBrowser;
process.env.PDF_MAX_PAGES = "1";
process.env.PDF_MAX_WAITING = "1";

const { htmlToPdf, pdfQueue, PDF_BUSY_MESSAGE } = await import("../../../src/common/export/htmlPdf.js");

after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("PDF render queue", () => {
  it("refuses a render beyond the slots and the waiting room", async () => {
    const first = htmlToPdf("<p>one</p>").catch(error => error);
    const second = htmlToPdf("<p>two</p>").catch(error => error);
    assert.deepEqual(pdfQueue(), { running: 1, waiting: 1 });

    const third = await htmlToPdf("<p>three</p>").catch(error => error);
    assert.equal(third.status, 503);
    assert.equal(third.message, PDF_BUSY_MESSAGE);
    assert.equal(third.retryAfterSeconds, 30);

    /* The stand-in browser never answers: both queued renders fail as unavailable, in turn */
    for (const outcome of await Promise.all([first, second])) assert.equal(outcome.status, 503);
    assert.deepEqual(pdfQueue(), { running: 0, waiting: 0 });
  });
});
