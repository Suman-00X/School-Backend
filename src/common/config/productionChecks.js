/* The production start-up checks of env.config.js (assertReadyToServe and the lists behind it) */
import { str } from "./envReaders.js";

/* What an API or worker process refuses to start with in production (AUD-006, AUD-011).
   Scripts (migrations, backups, school creation) import this module too and are not held
   to these. Two explicit exceptions, each logged at every start:
   - ALLOW_LOCAL_STORAGE=true: uploaded files on this host's disk (one server with a backed-up
     volume, e.g. docker-compose.prod.yml without S3);
   - ALLOW_DEVELOPMENT_SETTINGS=true: console/memory email, SMS and WhatsApp, http or localhost URLs and
     no ALLOWED_ORIGINS, for the development stack (docker-compose.yml) only. */
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i;
const urlProblem = (key, value, { development }) => {
  if (!str(key)) return `${key} is required (the public address people and gateways use)`;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return `${key} must be a URL (got "${value}")`;
  }
  if (development) return null;
  if (LOCAL_HOST.test(parsed.hostname)) return `${key} points at this machine (${parsed.hostname})`;
  if (parsed.protocol !== "https:") return `${key} must use https`;
  return null;
};
/* 32 bytes, as 64 hex characters or base64 (common/crypto/keys.js) */
const encryptionKeyProblem = raw => {
  if (!raw) return "DATA_ENCRYPTION_KEY is required (32 bytes, e.g. openssl rand -hex 32)";
  const bytes = /^[0-9a-f]{64}$/i.test(raw) ? 32 : Buffer.from(raw, "base64").length;
  return bytes === 32 ? null : "DATA_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)";
};

/* Staging and production run as the least-privilege role, never as the owner that migrations
   and backups use (AUD-018, AUD-041): the development project's strings connect as its
   owner (Neon names it <db>_owner), so pasting them into production is refused here too */
const userOf = url => {
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return "";
  }
};

export const productionChecks = (config, allowed) => {
  const ownerRoleProblem = () => {
    const user = userOf(config.databaseUrl);
    if (!user) return null;
    const fix = "use the runtime role (node scripts/db-roles.js --create, docs/OPERATIONS.md › Database roles)";
    if (str("POSTGRES_ADMIN_URL") && userOf(str("POSTGRES_ADMIN_URL")) === user) {
      return `DATABASE_URL connects as ${user}, the owner role of POSTGRES_ADMIN_URL: ${fix}, and keep POSTGRES_ADMIN_URL out of the API and worker`;
    }
    if (/_owner$/i.test(user)) return `DATABASE_URL connects as ${user}, a database owner role: ${fix}`;
    return null;
  };

  const productionProblems = () => {
    const development = allowed.developmentSettings;
    const out = [];
    const add = problem => problem && out.push(problem);
    if (["staging", "production"].includes(config.appEnv)) add(ownerRoleProblem());
    /* Durable jobs, shared revocation markers, sign-in throttles and rate limits (AUD-011, AUD-042):
     no in-process fallback in production (docs/DECISIONS.md AR-A2-1) */
    if (!config.redisUrl) add("REDIS_URL is required (durable background jobs and the shared cache)");
    if (Buffer.byteLength(config.jwtSecret ?? "") < 32) {
      add("JWT_SECRET must be at least 32 bytes (e.g. openssl rand -hex 32)");
    }
    /* The admin console signs its sessions with its own key (AUD-165) */
    if (!config.platform.platformJwtSecretSet) {
      add("PLATFORM_JWT_SECRET is required (the admin console's own signing key, e.g. openssl rand -hex 32)");
    } else if (Buffer.byteLength(config.platform.jwtSecret) < 32) {
      add("PLATFORM_JWT_SECRET must be at least 32 bytes (e.g. openssl rand -hex 32)");
    } else if (config.platform.jwtSecret === config.jwtSecret) {
      add("PLATFORM_JWT_SECRET must differ from JWT_SECRET");
    }
    add(encryptionKeyProblem(config.dataEncryptionKey));
    if (config.storage.driver === "local" && !allowed.localStorage) {
      add(
        "STORAGE_DRIVER=local keeps uploads on this container's disk: use s3, or set ALLOW_LOCAL_STORAGE=true on a single host with a backed-up volume"
      );
    }
    if (config.storage.driver === "s3" && !config.storage.s3Bucket) add("STORAGE_DRIVER=s3 requires S3_BUCKET");
    if (config.email.driver === "smtp" && !config.email.smtpUrl) add("EMAIL_DRIVER=smtp requires SMTP_URL");
    if (["console", "memory"].includes(config.email.driver) && !development) {
      add(`EMAIL_DRIVER=${config.email.driver} sends no email: use smtp`);
    }
    if (config.sms.driver === "http" && !config.sms.httpUrl) add("SMS_DRIVER=http requires SMS_HTTP_URL");
    if (config.sms.driver === "msg91" && !config.sms.msg91.authKey) add("SMS_DRIVER=msg91 requires MSG91_AUTH_KEY");
    if (["console", "memory"].includes(config.sms.driver) && !development) {
      add(`SMS_DRIVER=${config.sms.driver} sends no SMS: use msg91 or http, or off if the schools do not use SMS`);
    }
    if (config.whatsapp.driver === "meta" && !config.whatsapp.appSecret) {
      add("WHATSAPP_DRIVER=meta requires WHATSAPP_APP_SECRET (it verifies the delivery-status webhooks)");
    }
    if (["console", "memory"].includes(config.whatsapp.driver) && !development) {
      add(`WHATSAPP_DRIVER=${config.whatsapp.driver} sends no WhatsApp message: use meta, or off`);
    }
    add(urlProblem("APP_URL", config.appUrl, { development }));
    add(urlProblem("WEB_APP_URL", config.webAppUrl, { development }));
    if (!config.allowedOrigins.length && !development) {
      add("ALLOWED_ORIGINS is required (the web app's origin, e.g. https://app.school.example)");
    }
    /* Tracing on with no collector would send every span to localhost:4318 and lose it */
    if (config.otel.enabled && !config.otel.endpoint) {
      add(
        "OTEL_ENABLED=true requires OTEL_EXPORTER_OTLP_ENDPOINT (the collector's OTLP/HTTP address, e.g. http://otel-collector:4318)"
      );
    }
    /* 0 must be stated: behind an unstated proxy every client would share the proxy's IP */
    if (process.env.TRUST_PROXY_HOPS?.trim() === undefined || process.env.TRUST_PROXY_HOPS.trim() === "") {
      add("TRUST_PROXY_HOPS is required: the number of proxies in front of the API (0 if none)");
    }
    return out;
  };

  /* The production exceptions in force, logged at every start (src/server.js, src/worker.js) */
  const productionExceptions = () =>
    config.isProduction
      ? [
          allowed.localStorage && config.storage.driver === "local" && "ALLOW_LOCAL_STORAGE",
          allowed.developmentSettings && "ALLOW_DEVELOPMENT_SETTINGS"
        ].filter(Boolean)
      : [];

  /* src/server.js and src/worker.js, before connecting to anything */
  const assertReadyToServe = processName => {
    if (!config.isProduction) return;
    const problems = productionProblems();
    if (problems.length) {
      throw new Error(
        `Refusing to start the ${processName} in production (see docs/OPERATIONS.md, Configuration):\n- ${problems.join("\n- ")}`
      );
    }
  };

  return { productionProblems, productionExceptions, assertReadyToServe };
};
