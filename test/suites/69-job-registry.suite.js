import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { describe, it } from "node:test";

/* With Redis, the API only enqueues jobs and the worker (src/worker.js) runs them, so a job the
   API can enqueue but the worker has no handler for waits for ever. Each process's job registry
   is read in a child process that loads exactly what that entry point imports (its static
   imports, without running it): every job the API defines must be defined in the worker, and by
   the job registry src/jobs.js itself, not as a by-product of some other import; and every file
   that defines a job, schedule or event subscriber is listed by src/jobs.js (or by an index.js it
   lists, as communication/subscribers). Found by this suite: the sign-in code job
   (auth.sendSignInCode) was defined in the API only. */

const ROOT = path.resolve(import.meta.dirname, "../..");
const run = promisify(execFile);

/* The relative static imports of an entry file, as absolute file URLs */
const importsOf = entry => {
  const source = fs.readFileSync(path.join(ROOT, "src", entry), "utf8");
  return [...source.matchAll(/^import\s+(?:[^'"]*?\s+from\s+)?"(\.[^"]+)";/gm)].map(
    match => new URL(match[1], new URL(`src/${entry}`, `file://${ROOT}/`)).href
  );
};

/* The job names defined once everything `entry` imports is loaded */
const jobsLoadedBy = async entry => {
  const queue = new URL("src/common/jobs/queue.js", `file://${ROOT}/`).href;
  const script = `
    for (const url of ${JSON.stringify(importsOf(entry))}) await import(url);
    const { definedJobNames } = await import(${JSON.stringify(queue)});
    process.stdout.write(JSON.stringify(definedJobNames()));
    process.exit(0);`;
  const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], {
    cwd: ROOT,
    /* Loading connects to nothing; the configuration only needs these to be set */
    env: {
      DATABASE_URL: "postgres://unused@127.0.0.1:1/unused",
      MONGO_URI: "mongodb://127.0.0.1:1/unused",
      JWT_SECRET: "job-registry-test",
      ...process.env,
      LOG_LEVEL: "silent"
    },
    maxBuffer: 10 * 1024 * 1024
  });
  return new Set(JSON.parse(stdout));
};

/* Files under src that define a job, schedule or subscriber at top level */
const jobFiles = () => {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (
        file.endsWith(".js") &&
        /^(export )?(const \w+ = )?(defineJob|defineSchedule|subscribe)\(/m.test(fs.readFileSync(file, "utf8"))
      ) {
        found.push(new URL(`file://${file}`).href);
      }
    }
  };
  walk(path.join(ROOT, "src"));
  return found;
};

const missing = (from, to) => [...from].filter(name => !to.has(name)).sort();

describe("jobs: every job the API can enqueue has a handler in the worker", () => {
  it("the worker and the job registry (src/jobs.js) define every job the API defines", async () => {
    const [api, worker, registry] = await Promise.all([
      jobsLoadedBy("server.js"),
      jobsLoadedBy("worker.js"),
      jobsLoadedBy("jobs.js")
    ]);
    assert.ok(api.size > 30, `the API defines ${api.size} jobs`);
    assert.ok(
      api.has("auth.sendSignInCode") && worker.has("auth.sendSignInCode"),
      "the sign-in code job runs in the worker"
    );
    assert.deepEqual(missing(api, worker), [], "defined in the API but not in the worker");
    assert.deepEqual(missing(api, registry), [], "defined in the API but not registered by src/jobs.js");
  });

  it("every file that defines a job, schedule or subscriber is listed by src/jobs.js", () => {
    const listed = new Set(importsOf("jobs.js"));
    for (const url of [...listed].filter(url => url.endsWith("/index.js"))) {
      const entry = path.relative(path.join(ROOT, "src"), new URL(url).pathname);
      for (const inner of importsOf(entry)) listed.add(inner);
    }
    const unlisted = jobFiles()
      .filter(url => !listed.has(url))
      .map(url => path.relative(ROOT, new URL(url).pathname))
      .sort();
    assert.deepEqual(unlisted, [], "add these to src/jobs.js");
  });
});
