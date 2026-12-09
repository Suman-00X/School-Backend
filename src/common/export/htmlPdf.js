import { existsSync } from "node:fs";
import puppeteer from "puppeteer-core";
import env from "../config/env.config.js";
import { AppError, ERROR_CODES, serviceUnavailable } from "../http/errors.js";
import { logger } from "../logging/logger.js";
import { counter, histogram } from "../observability/metrics.js";

/* HTML -> PDF with a headless Chrome/Chromium (PDF_BROWSER_PATH, else a usual install path).
   The HTML may be written by a school, so every page renders with JavaScript off and no
   network: only data: URLs load (embed images and fonts as data URIs). Pages honour CSS
   @page (size, margins); A4 when the CSS sets none.

   One browser is shared by the process, launched on first use and closed when idle;
   at most PDF_MAX_PAGES documents render at once and at most PDF_MAX_WAITING wait for a
   turn (AUD-083): beyond that a request is refused at once with 503 "busy, try again"
   instead of queueing for ever. */

const CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable"
];
const IDLE_CLOSE_MS = 5 * 60 * 1000;

const executablePath = () => env.pdf.browserPath ?? CANDIDATES.find(path => existsSync(path));
/* The browser PDFs would print with, or undefined (tests skip PDF checks without one) */
export const pdfBrowserPath = executablePath;

let browserPromise = null;
let idleTimer = null;
let running = 0;
const waiting = [];

const launch = () => {
  const path = executablePath();
  if (!path) {
    throw serviceUnavailable(
      "PDF printing is not set up on this server: install Chrome or Chromium, or set PDF_BROWSER_PATH"
    );
  }
  if (browserPromise) return browserPromise;
  /* An old browser closing must not forget a newer one */
  const launched = puppeteer
    .launch({
      executablePath: path,
      headless: true,
      args: [
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--no-first-run",
        ...(env.pdf.noSandbox ? ["--no-sandbox"] : [])
      ]
    })
    .then(browser => {
      browser.on("disconnected", () => {
        if (browserPromise === launched) browserPromise = null;
      });
      return browser;
    })
    .catch(error => {
      if (browserPromise === launched) browserPromise = null;
      logger.error({ err: error }, "PDF browser failed to start");
      throw serviceUnavailable("PDF printing is unavailable: the browser could not start");
    });
  browserPromise = launched;
  return browserPromise;
};

const stopIdleTimer = () => {
  clearTimeout(idleTimer);
  idleTimer = null;
};

export const PDF_BUSY_MESSAGE = "PDF printing is busy right now. Please try again in a minute.";
const busy = () =>
  Object.assign(new AppError(503, ERROR_CODES.SERVICE_UNAVAILABLE, PDF_BUSY_MESSAGE), {
    retryAfterSeconds: 30,
    pdfBusy: true
  });

/* A slot to render in. A waiting request is handed the slot of the one that finishes, so
   `running` never drops to 0 while anything is queued. A full queue refuses at once. */
const acquire = async () => {
  if (running >= env.pdf.maxPages && waiting.length >= env.pdf.maxWaiting) throw busy();
  stopIdleTimer();
  if (running >= env.pdf.maxPages) await new Promise(resolve => waiting.push(resolve));
  else running++;
  stopIdleTimer();
};

/* The idle close starts only when nothing renders and nothing waits */
const release = () => {
  const next = waiting.shift();
  if (next) return next();
  running--;
  if (!running && browserPromise) {
    stopIdleTimer();
    idleTimer = setTimeout(closeHtmlPdf, IDLE_CLOSE_MS);
    idleTimer.unref();
  }
};

/* Renders by outcome (AR-CQO-3; alert SchoolPdfRendersFailing): completed, timeout (the page
   or the print took longer than PDF_TIMEOUT_MS), unavailable (no browser, or it would not
   start), busy (refused: PDF_MAX_WAITING already waiting), failed (anything else).
   Certificates and report cards print here. */
const renders = counter("pdf_renders_total", "HTML-to-PDF renders by outcome", ["outcome"]);
const renderDuration = histogram(
  "pdf_render_duration_seconds",
  "HTML-to-PDF render time, waiting for a slot included",
  [],
  [0.25, 0.5, 1, 2, 5, 10, 20, 40]
);
for (const outcome of ["completed", "timeout", "unavailable", "busy", "failed"]) renders.inc({ outcome }, 0);
const renderOutcome = error => {
  if (error?.pdfBusy) return "busy";
  if (error?.name === "TimeoutError") return "timeout";
  if (error?.status === 503) return "unavailable";
  return "failed";
};

/* html: a complete document -> PDF Buffer */
export const htmlToPdf = async html => {
  const started = process.hrtime.bigint();
  try {
    const pdf = await render(html);
    renders.inc({ outcome: "completed" });
    return pdf;
  } catch (error) {
    renders.inc({ outcome: renderOutcome(error) });
    throw error;
  } finally {
    renderDuration.observe({}, Number(process.hrtime.bigint() - started) / 1e9);
  }
};

/* Documents rendering and waiting now (tests, readiness) */
export const pdfQueue = () => ({ running, waiting: waiting.length });

const render = async html => {
  await acquire();
  let context;
  try {
    const browser = await launch();
    /* Its own context per document: no cookies, cache or storage shared between them */
    context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", request => {
      const url = request.url();
      if (url.startsWith("data:") || url === "about:blank") request.continue();
      else request.abort("blockedbyclient");
    });
    await page.setContent(html, { waitUntil: "load", timeout: env.pdf.timeoutMs });
    const pdf = await page.pdf({
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      timeout: env.pdf.timeoutMs
    });
    return Buffer.from(pdf);
  } finally {
    await context?.close().catch(() => {});
    release();
  }
};

/* Shutdown: wait for the documents being printed (and queued) until the deadline -> true if done */
export const drainHtmlPdf = async deadline => {
  while ((running > 0 || waiting.length > 0) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return running === 0 && waiting.length === 0;
};

/* Close the shared browser (idle, or the process is stopping) */
export const closeHtmlPdf = async () => {
  const pending = browserPromise;
  browserPromise = null;
  const browser = await pending?.catch(() => null);
  await browser?.close().catch(() => {});
};
