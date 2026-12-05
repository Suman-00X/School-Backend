import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";

/* The suites that need a real Redis (BullMQ jobs, shared rate limits and revocation) run
   against TEST_REDIS_URL. When it is not set, a throwaway redis-server is started on a free
   port if the binary is installed (REDIS_SERVER, else redis-server on the PATH or Homebrew's),
   with no persistence, and stopped at the end (AUD-026). Without either the suites are skipped
   with `redisSkipReason`. CI sets TEST_REDIS_URL to its service container. */
const CANDIDATES = [process.env.REDIS_SERVER, "/opt/homebrew/bin/redis-server", "/usr/local/bin/redis-server"];

let child = null;

const findBinary = () => {
  for (const candidate of CANDIDATES) if (candidate && fs.existsSync(candidate)) return candidate;
  const which = spawnSync("sh", ["-c", "command -v redis-server"], { encoding: "utf8" });
  return which.status === 0 ? which.stdout.trim() : null;
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/* PING until it answers PONG */
const answers = port =>
  new Promise(resolve => {
    const socket = net.connect(port, "127.0.0.1");
    socket.setTimeout(500);
    socket.once("connect", () => socket.write("PING\r\n"));
    socket.once("data", data => {
      socket.destroy();
      resolve(data.toString().startsWith("+PONG"));
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });

/* Sets TEST_REDIS_URL (call before the suites are imported: they read it at load) */
export const startTestRedis = async () => {
  if (process.env.TEST_REDIS_URL) return { url: process.env.TEST_REDIS_URL, started: false };
  const binary = findBinary();
  if (!binary) return { url: null, started: false };
  const port = await freePort();
  child = spawn(
    binary,
    ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--protected-mode", "yes"],
    { stdio: "ignore" }
  );
  process.once("exit", () => child?.kill("SIGKILL"));
  const until = Date.now() + 10_000;
  while (Date.now() < until) {
    if (await answers(port)) {
      process.env.TEST_REDIS_URL = `redis://127.0.0.1:${port}`;
      return { url: process.env.TEST_REDIS_URL, started: true };
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  child.kill("SIGKILL");
  child = null;
  throw new Error(`redis-server (${binary}) did not answer on port ${port} within 10 s`);
};

export const stopTestRedis = async () => {
  if (!child) return;
  const exited = new Promise(resolve => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
  child = null;
};

export const redisSkipReason = () =>
  process.env.TEST_REDIS_URL
    ? false
    : "TEST_REDIS_URL is not set and no redis-server binary was found (install Redis, or set TEST_REDIS_URL)";
