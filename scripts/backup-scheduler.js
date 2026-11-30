/* Runs scripts/backup.js on a schedule, for a long-running container: the `backup` service
   of docker-compose.prod.yml. Where the platform has a scheduler, use it instead (cron,
   systemd timer, Kubernetes CronJob, ECS scheduled task) with `sh scripts/backup.sh`;
   examples in docs/OPERATIONS.md.

     node scripts/backup-scheduler.js            # runs until SIGTERM
     node scripts/backup-scheduler.js --check    # exit 1 if the last complete backup is too old

   BACKUP_SCHEDULE_UTC   daily start times, UTC, comma-separated. Default "20:30" (02:00 IST).
                         "20:30,08:30" = twice a day (a lower RPO for the portable copy).
   BACKUP_RUN_ON_START   "yes": one backup as soon as the container starts
   BACKUP_MAX_AGE_HOURS  for --check (the container health check), default 26

   A failed backup is logged and reported by backup.js itself (exit code, BACKUP_FAILURE_URL);
   the scheduler carries on with the next slot. Never two runs at once: backup.js also locks. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const backupDir = path.resolve(process.env.BACKUP_DIR || "./backups");

if (process.argv.includes("--check")) {
  const maxAgeHours = Number(process.env.BACKUP_MAX_AGE_HOURS ?? 26);
  try {
    const last = JSON.parse(fs.readFileSync(path.join(backupDir, "last-success.json"), "utf8"));
    const ageHours = (Date.now() - Date.parse(last.finishedAt)) / 3_600_000;
    if (!(ageHours <= maxAgeHours)) {
      console.error(`Last complete backup ${last.name} is ${ageHours.toFixed(1)} h old (limit ${maxAgeHours} h)`);
      process.exit(1);
    }
    console.log(`Last complete backup ${last.name}, ${ageHours.toFixed(1)} h ago`);
    process.exit(0);
  } catch (error) {
    console.error(`No complete backup recorded in ${backupDir} (${error.code ?? error.message})`);
    process.exit(1);
  }
}

const slots = (process.env.BACKUP_SCHEDULE_UTC || "20:30")
  .split(",")
  .map(text => text.trim())
  .filter(Boolean)
  .map(text => {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
    if (!match) throw new Error(`BACKUP_SCHEDULE_UTC: "${text}" is not HH:MM`);
    return Number(match[1]) * 60 + Number(match[2]);
  });

const nextRun = (from = new Date()) => {
  const minutesNow = from.getUTCHours() * 60 + from.getUTCMinutes();
  const candidates = slots.map(slot => {
    const at = new Date(from);
    at.setUTCHours(Math.floor(slot / 60), slot % 60, 0, 0);
    if (slot <= minutesNow) at.setUTCDate(at.getUTCDate() + 1);
    return at;
  });
  return new Date(Math.min(...candidates));
};

let child = null;
let timer = null;
let stopping = false;

const runBackup = () =>
  new Promise(resolve => {
    const started = Date.now();
    console.log(`[backup-scheduler] ${new Date().toISOString()} starting backup`);
    child = spawn(process.execPath, [path.join(import.meta.dirname, "backup.js")], { stdio: "inherit" });
    child.on("close", code => {
      child = null;
      const minutes = ((Date.now() - started) / 60_000).toFixed(1);
      console.log(
        `[backup-scheduler] backup ${code === 0 ? "complete" : `FAILED (exit ${code})`} after ${minutes} min`
      );
      resolve(code);
    });
  });

const schedule = () => {
  if (stopping) return;
  const at = nextRun();
  console.log(`[backup-scheduler] next backup at ${at.toISOString()}`);
  /* Slots are at most a day apart, well inside setTimeout's range */
  timer = setTimeout(async () => {
    await runBackup();
    schedule();
  }, at.getTime() - Date.now());
};

const stop = signal => {
  stopping = true;
  clearTimeout(timer);
  if (!child) process.exit(0);
  /* Let a running backup finish (the container's stop grace period bounds this) */
  console.log(`[backup-scheduler] ${signal}: waiting for the running backup to finish`);
  child.on("close", () => process.exit(0));
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

console.log(`[backup-scheduler] daily at ${process.env.BACKUP_SCHEDULE_UTC || "20:30"} UTC, into ${backupDir}`);
if (process.env.BACKUP_RUN_ON_START === "yes") await runBackup();
schedule();
