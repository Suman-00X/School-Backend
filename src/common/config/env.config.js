import dotenv from "dotenv";

dotenv.config({ quiet: true });

/* Configuration, validated once when this module loads (AUD-006): every number must parse,
   every choice must be one of its values, and the problems are reported together. A typo
   (RATE_LIMIT_MAX=3OO) stops the process instead of turning a feature off. What only an API
   or worker must have in production is checked by assertReadyToServe() (end of the file). */
const problems = [];

const required = ["DATABASE_URL", "MONGO_URI", "JWT_SECRET"];
const missing = required.filter(key => !process.env[key]?.trim());
if (missing.length) {
  throw new Error(`Missing required env: ${missing.join(", ")}. Set them in .env and restart.`);
}

const str = (key, fallback = undefined) => process.env[key]?.trim() || fallback;
const list = key =>
  str(key)
    ? str(key)
        .split(",")
        .map(v => v.trim())
        .filter(Boolean)
    : [];

/* A count or duration: a whole number >= min (default 0) */
const nonNegative = (key, fallback, { min = 0 } = {}) => {
  const raw = str(key);
  if (raw === undefined) return fallback;
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min) {
    problems.push(`${key} must be a whole number of ${min} or more (got "${raw}")`);
    return fallback;
  }
  return value;
};
const num = nonNegative;
/* At least 1 (limits, sizes, timeouts that cannot be off) */
const positive = (key, fallback) => nonNegative(key, fallback, { min: 1 });
const oneOf = (key, allowed, fallback) => {
  const value = str(key, fallback);
  if (!allowed.includes(value)) {
    problems.push(`${key} must be one of ${allowed.join(", ")} (got "${value}")`);
    return fallback;
  }
  return value;
};
/* Every variable starting with the prefix, as { REST_OF_NAME: value } (template ids) */
const prefixed = prefix =>
  Object.fromEntries(
    Object.entries(process.env)
      .filter(([key, value]) => key.startsWith(prefix) && value?.trim())
      .map(([key, value]) => [key.slice(prefix.length), value.trim()])
  );
/* A fraction from 0 to 1 */
const ratio = (key, fallback) => {
  const raw = str(key);
  if (raw === undefined) return fallback;
  const value = /^(0(\.\d+)?|1(\.0+)?|\.\d+)$/.test(raw) ? Number(raw) : NaN;
  if (Number.isNaN(value)) {
    problems.push(`${key} must be a number from 0 to 1 (got "${raw}")`);
    return fallback;
  }
  return value;
};
const flag = key => {
  const value = oneOf(key, ["true", "false"], "false");
  return value === "true";
};

const nodeEnv = oneOf("NODE_ENV", ["development", "test", "production"], "development");

/* Which environment this is (AUD-018): NODE_ENV switches the production safeguards, APP_ENV
   names the data set. Staging runs NODE_ENV=production with APP_ENV=staging; the development
   compose stack runs the production image with APP_ENV=development. Start-up compares it
   with the platform database's environment marker (common/config/environment.js). */
const appEnv = oneOf(
  "APP_ENV",
  ["development", "test", "staging", "production"],
  nodeEnv === "production" ? "production" : nodeEnv
);
if (["staging", "production"].includes(appEnv) && nodeEnv !== "production") {
  problems.push(`APP_ENV=${appEnv} needs NODE_ENV=production (the production safeguards)`);
}

/* "postgres://u:p@host/platform?x" -> "postgres://u:p@host/{database}?x", also for strings
   the URL parser refuses, such as "mongodb://h1:27017,h2:27017/platform?replicaSet=rs" */
export const withDatabasePlaceholder = url => {
  try {
    const parsed = new URL(url);
    parsed.pathname = "/__SCHOOL_DATABASE__";
    return parsed.toString().replace("__SCHOOL_DATABASE__", "{database}");
  } catch {
    const match = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)(?:\/[^?#]*)?(.*)$/i.exec(url ?? "");
    return match ? `${match[1]}/{database}${match[2]}` : url;
  }
};

/* Access-log files are the record of who read what; CERT-In expects 180 days of logs */
const accessLogRetentionDays = nonNegative("ACCESS_LOG_RETENTION_DAYS", 180);
if (
  nodeEnv === "production" &&
  str("ACCESS_LOG") === "file" &&
  accessLogRetentionDays > 0 &&
  accessLogRetentionDays < 180
) {
  problems.push(
    "ACCESS_LOG_RETENTION_DAYS must be at least 180 in production (CERT-In Directions 2022), or 0 to keep every file"
  );
}

/* Where each school's database goes. Without {database} every school would resolve to the
   same database, so start-up stops instead. */
const databaseTemplate = (key, baseKey) => {
  const template = str(key, withDatabasePlaceholder(str(baseKey)));
  if (!template?.includes("{database}")) {
    problems.push(
      str(key)
        ? `${key} must contain {database} (replaced by each school's database name)`
        : `${baseKey} is not a connection string a school's database name can be put into: set ${key} with {database}`
    );
  }
  return template;
};

/* The mock gateway accepts any keys and invents payments: never in production */
if (nodeEnv === "production" && str("PAYMENT_PROVIDER") === "mock") {
  problems.push("PAYMENT_PROVIDER=mock is not allowed in production. Remove it (Razorpay is the default).");
}

const config = {
  nodeEnv,
  appEnv,
  isProduction: nodeEnv === "production",
  isTest: nodeEnv === "test",
  port: num("PORT", 3000),
  /* HTTP server timing behind a load balancer or reverse proxy: idle keep-alive connections
     must outlive the proxy's (60 s on most balancers, 55 s in ops/caddy/Caddyfile), or the
     proxy reuses a socket Node is closing and the client gets a 502 (docs/OPERATIONS.md) */
  http: {
    keepAliveTimeoutMs: num("HTTP_KEEP_ALIVE_TIMEOUT_MS", 65_000),
    headersTimeoutMs: num("HTTP_HEADERS_TIMEOUT_MS", num("HTTP_KEEP_ALIVE_TIMEOUT_MS", 65_000) + 1_000),
    /* Whole request, including slow uploads and long exports; the proxy's limit is a little longer */
    requestTimeoutMs: num("HTTP_REQUEST_TIMEOUT_MS", 120_000)
  },
  /* Graceful shutdown (common/http/lifecycle.js): readiness answers 503 for the delay, then
     requests, jobs and PDF renders in flight may finish until the timeout. Keep the timeout
     below the orchestrator's stop grace period (30 s in the compose files). */
  shutdown: {
    timeoutMs: positive("SHUTDOWN_TIMEOUT_MS", 25_000),
    readinessDelayMs: nonNegative("SHUTDOWN_READINESS_DELAY_MS", 5_000)
  },
  /* Public base URL of this API (links in emails, payment callbacks, download URLs) */
  appUrl: str("APP_URL", `http://localhost:${num("PORT", 3000)}`),
  trustProxyHops: nonNegative("TRUST_PROXY_HOPS", 0),
  logLevel: oneOf(
    "LOG_LEVEL",
    ["fatal", "error", "warn", "info", "debug", "trace", "silent"],
    nodeEnv === "test" ? "silent" : "info"
  ),
  /* Release identifier on every log line (e.g. the git SHA, set by the deploy) */
  appVersion: str("APP_VERSION", "dev"),
  /* Requests and database queries slower than this are logged as warnings */
  slowRequestMs: num("SLOW_REQUEST_MS", 1000),
  slowQueryMs: num("SLOW_QUERY_MS", 500),
  /* One line per HTTP request for monitoring the API (see logging/accessLog.js) */
  accessLog: {
    mode: oneOf("ACCESS_LOG", ["file", "stdout", "off"], { test: "off", production: "stdout" }[nodeEnv] ?? "file"),
    dir: str("ACCESS_LOG_DIR", "./logs"),
    /* CERT-In Directions (2022): logs kept 180 days; 0 keeps every file. Production refuses less (below) */
    retentionDays: accessLogRetentionDays,
    /* Exact paths left out, e.g. load-balancer probes: /health,/ready */
    ignore: list("ACCESS_LOG_IGNORE")
  },

  /* The PLATFORM database: the registry of schools (see tenancy/context.js) */
  databaseUrl: str("DATABASE_URL"),
  pgPoolMax: positive("PG_POOL_MAX", 10),
  /* Every PostgreSQL wait is bounded, on the platform pool and every school's pool
     (milliseconds; 0 turns a limit off). See docs/OPERATIONS.md, "Database time limits". */
  postgres: {
    /* Waiting for a free pooled connection: then 503 */
    connectionTimeoutMs: nonNegative("PG_CONNECTION_TIMEOUT_MS", 5000),
    /* One statement: then 503 */
    statementTimeoutMs: nonNegative("PG_STATEMENT_TIMEOUT_MS", 30_000),
    /* Waiting for a row or table lock held by someone else: then 409 */
    lockTimeoutMs: nonNegative("PG_LOCK_TIMEOUT_MS", 10_000),
    /* A transaction left open while the application does something else: the server ends it */
    idleInTransactionTimeoutMs: nonNegative("PG_IDLE_IN_TRANSACTION_TIMEOUT_MS", 30_000),
    /* How the three server-side limits are set: connection (startup parameters, every
       statement), transaction (SET LOCAL in each transaction, for transaction-mode poolers
       such as Neon's -pooler host, which refuse session settings) or auto (transaction for
       a -pooler host or ?pgbouncer=true, else connection) */
    timeoutsVia: oneOf("PG_TIMEOUTS_VIA", ["auto", "connection", "transaction"], "auto"),
    /* A school whose requests wait this long for a connection is reported as saturated
       (a warning log line, GET /ready, school_pg_pools_saturated) */
    saturationMs: nonNegative("PG_POOL_SATURATION_MS", 2000),
    /* The most PostgreSQL connections one process should open: its share of the server's
       max_connections (or of the pooler's limit). Start-up warns when the pools allow more:
       TENANT_MAX_OPEN x TENANT_POOL_MAX + PG_POOL_MAX. 0 turns the warning off. */
    connectionCeiling: nonNegative("PG_CONNECTION_CEILING", 100)
  },
  /* The MongoDB server (cluster) the schools' databases live on */
  mongoUri: str("MONGO_URI"),

  /* Database per school (D-45). By default each school's databases are on the same servers
     as DATABASE_URL / MONGO_URI, named school_<code>: one string per server is enough.
     The templates can point elsewhere (e.g. Neon's pooled host); a school can also be given
     its own connection strings when it is created. */
  tenancy: {
    databaseUrlTemplate: databaseTemplate("TENANT_DATABASE_URL_TEMPLATE", "DATABASE_URL"),
    mongoUrlTemplate: databaseTemplate("TENANT_MONGO_URI_TEMPLATE", "MONGO_URI"),
    /* Allowed to CREATE DATABASE (Neon: the project owner's direct, non-pooled string) */
    postgresAdminUrl: str("POSTGRES_ADMIN_URL", str("DATABASE_URL")),
    databasePrefix: str("TENANT_DATABASE_PREFIX", "school_"),
    /* Connection pools kept open per process, and connections per school */
    maxOpenTenants: positive("TENANT_MAX_OPEN", 50),
    poolMaxPerTenant: positive("TENANT_POOL_MAX", 5),
    /* A school whose database is behind the code's migrations: refuse (503) | warn | off */
    schemaCheck: oneOf("TENANT_SCHEMA_CHECK", ["refuse", "warn", "off"], "refuse")
  },
  /* Migration runs (src/common/tenancy/migrator.js): every statement gives up after the lock
     timeout instead of queueing a school's traffic behind it */
  migrations: {
    lockTimeout: str("MIGRATION_LOCK_TIMEOUT", "5s"),
    statementTimeout: str("MIGRATION_STATEMENT_TIMEOUT", "5min"),
    /* How long a run waits for another run's lock on the same database */
    lockWaitSeconds: num("MIGRATION_LOCK_WAIT_SECONDS", 60),
    /* The API's least-privilege database role (the user in DATABASE_URL when it is not the
       owner): every migration run grants it row rights (src/common/tenancy/roles.js) */
    appRole: str("DATABASE_APP_ROLE")
  },
  /* Jobs and the shared cache. Required in production (src/server.js refuses to start
     without it); without it, development and tests run jobs and cache in-process */
  redisUrl: str("REDIS_URL"),
  /* Every shared-cache command (revocation markers, throttles, cached lookups) gives up after this */
  redisCommandTimeoutMs: nonNegative("REDIS_COMMAND_TIMEOUT_MS", 1000) || 1000,
  jobs: {
    /* Handing a job to BullMQ gives up after this; the outbox keeps it (AUD-071) */
    enqueueTimeoutMs: nonNegative("JOBS_ENQUEUE_TIMEOUT_MS", 2000) || 2000,
    /* The job outbox (jobs/outbox.js): how often the worker sweeps every school for rows the
       queue has not taken, when such a row counts as stuck, how long sent rows are kept */
    outboxSweepSeconds: nonNegative("OUTBOX_SWEEP_SECONDS", 60) || 60,
    outboxStuckSeconds: nonNegative("OUTBOX_STUCK_SECONDS", 300),
    outboxRetentionDays: nonNegative("OUTBOX_RETENTION_DAYS", 7)
  },

  /* Timetable generation runs in worker threads, off the event loop (AUD-007): how many solves
     one process runs at once, how many may wait for a free thread (more are refused with 503),
     and how long past its own time limit a solve may run before its thread is terminated */
  scheduling: {
    solverThreads: positive("TIMETABLE_SOLVER_THREADS", 2),
    solverQueue: nonNegative("TIMETABLE_SOLVER_QUEUE", 10),
    solverGraceMs: nonNegative("TIMETABLE_SOLVER_GRACE_MS", 15_000)
  },

  jwtSecret: str("JWT_SECRET"),

  auth: {
    /* Access tokens are short; refresh tokens rotate on every use */
    accessTokenTtlSeconds: positive("ACCESS_TOKEN_TTL_SECONDS", 15 * 60),
    refreshTokenTtlDays: positive("REFRESH_TOKEN_TTL_DAYS", 30),
    /* Account lockout after repeated wrong passwords */
    maxFailedLogins: positive("AUTH_MAX_FAILED_LOGINS", 5),
    lockoutMinutes: num("AUTH_LOCKOUT_MINUTES", 15),
    /* Sign-in and reset requests per IP + email (refresh and links: 5× per IP) */
    rateLimitWindowMs: positive("AUTH_RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000),
    rateLimitMax: positive("AUTH_RATE_LIMIT_MAX", 10),
    /* Each request compares the token with the stored account (status, role), cached this
       long per user; 0 reads the database on every request (common/auth/accountState.js) */
    accountStateTtlSeconds: nonNegative("ACCOUNT_STATE_TTL_SECONDS", 30),
    /* Sign-in by mobile number (AUD-013): a 6-digit code by SMS, valid this long; this many
       wrong codes lock the number for AUTH_LOCKOUT_MINUTES; at most otpMaxSends codes per
       number in that window, and otpResendSeconds between two */
    otpTtlSeconds: positive("OTP_TTL_SECONDS", 300),
    otpMaxAttempts: positive("OTP_MAX_ATTEMPTS", 5),
    otpMaxSends: positive("OTP_MAX_SENDS", 5),
    otpResendSeconds: nonNegative("OTP_RESEND_SECONDS", 30),
    /* First sign-in slips (a username and a one-time code printed by the office) */
    slipTtlDays: positive("FIRST_SIGN_IN_SLIP_DAYS", 14)
  },
  /* The admin console (system admins, modules/platform) */
  platform: {
    /* Wrong sign-ins (password or authenticator code) before an account is locked for
       AUTH_LOCKOUT_MINUTES: from one IP, and from anywhere (counted per account in the cache) */
    maxFailedLogins: positive("PLATFORM_MAX_FAILED_LOGINS", 5),
    accountMaxFailedLogins: positive("PLATFORM_ACCOUNT_MAX_FAILED_LOGINS", 10),
    /* The name authenticator apps show next to the code */
    totpIssuer: str("PLATFORM_TOTP_ISSUER", "School platform"),
    /* A school's deletion runs this many days after it was confirmed (it can be cancelled until then) */
    deletionGraceDays: nonNegative("PLATFORM_DELETION_GRACE_DAYS", 14),
    /* Exported school archives are removed after this many days; download links last minutes */
    exportRetentionDays: positive("PLATFORM_EXPORT_RETENTION_DAYS", 7),
    exportLinkMinutes: positive("PLATFORM_EXPORT_LINK_MINUTES", 10)
  },
  /* Public URL of the web app (links in invitation and password-reset emails) */
  webAppUrl: str("WEB_APP_URL", str("APP_URL", `http://localhost:${num("PORT", 3000)}`)),
  /* 32 bytes (hex or base64) for encrypting sensitive fields; required in production */
  dataEncryptionKey: str("DATA_ENCRYPTION_KEY"),

  allowedOrigins: list("ALLOWED_ORIGINS"),
  /* General limits (common/http/security.js): requests without a valid token per IP, and
     signed-in requests per school and user, in each window */
  rateLimitWindowMs: positive("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000),
  rateLimitMax: positive("RATE_LIMIT_MAX", 1000),
  rateLimitUserMax: positive("RATE_LIMIT_USER_MAX", 1200),

  storage: {
    driver: oneOf("STORAGE_DRIVER", ["local", "s3"], "local"),
    localDir: str("STORAGE_LOCAL_DIR", "./storage"),
    s3Bucket: str("S3_BUCKET"),
    s3Region: str("S3_REGION", "ap-south-1"),
    s3Endpoint: str("S3_ENDPOINT"),
    /* Server-side encryption of stored files: AES256 (S3-managed keys), aws:kms (with
       S3_SSE_KMS_KEY_ID, or the account's default key), or none. Default: AES256 on AWS,
       none with S3_ENDPOINT (MinIO, R2… may refuse the header; encrypt the bucket there) */
    s3ServerSideEncryption: str("S3_SSE"),
    s3KmsKeyId: str("S3_SSE_KMS_KEY_ID"),
    maxUploadBytes: positive("MAX_UPLOAD_BYTES", 10 * 1024 * 1024)
  },

  email: {
    driver: oneOf("EMAIL_DRIVER", ["smtp", "console", "memory"], nodeEnv === "production" ? "smtp" : "console"),
    smtpUrl: str("SMTP_URL"),
    from: str("EMAIL_FROM", "School <no-reply@example.com>")
  },

  /* SMS (AUD-033): msg91 (MSG91 v5 Flow API) | http (JSON to your own adapter) | off (not used:
     deliveries are skipped) | console | memory (development, tests; refused in production).
     The platform's default DLT sender: header (SMS_SENDER_ID) and principal entity id; each
     school may register its own instead (Communication > Messaging). Template ids of the
     platform sender: SMS_TEMPLATE_<KEY>=<DLT template id>[:<provider template id>]. */
  sms: {
    driver: oneOf(
      "SMS_DRIVER",
      ["msg91", "http", "off", "console", "memory"],
      nodeEnv === "production" ? "http" : "console"
    ),
    httpUrl: str("SMS_HTTP_URL"),
    apiKey: str("SMS_API_KEY"),
    senderId: str("SMS_SENDER_ID"),
    entityId: str("SMS_DLT_ENTITY_ID"),
    /* Delivery reports of the http driver: HMAC-SHA256 of the body with this secret */
    webhookSecret: str("SMS_WEBHOOK_SECRET"),
    msg91: {
      authKey: str("MSG91_AUTH_KEY"),
      baseUrl: str("MSG91_BASE_URL", "https://control.msg91.com"),
      /* The body field naming the MSG91 template: template_id (current API) or flow_id (older flows) */
      templateField: oneOf("MSG91_TEMPLATE_FIELD", ["template_id", "flow_id"], "template_id"),
      /* Shared secret MSG91's delivery-report webhook sends (X-Webhook-Token header or ?token=) */
      webhookToken: str("MSG91_WEBHOOK_TOKEN")
    },
    templates: prefixed("SMS_TEMPLATE_")
  },

  /* WhatsApp Business Cloud API (AUD-033): meta | off | console | memory. The platform's own
     number (a school may bring its own); templates: WHATSAPP_TEMPLATE_<KEY>=<name>[:<language>] */
  whatsapp: {
    driver: oneOf("WHATSAPP_DRIVER", ["meta", "off", "console", "memory"], "off"),
    graphUrl: str("WHATSAPP_GRAPH_URL", "https://graph.facebook.com"),
    apiVersion: str("WHATSAPP_API_VERSION", "v21.0"),
    phoneNumberId: str("WHATSAPP_PHONE_NUMBER_ID"),
    accessToken: str("WHATSAPP_ACCESS_TOKEN"),
    /* Status webhooks: the app secret signs them, the verify token answers Meta's check */
    appSecret: str("WHATSAPP_APP_SECRET"),
    verifyToken: str("WHATSAPP_WEBHOOK_VERIFY_TOKEN"),
    templates: prefixed("WHATSAPP_TEMPLATE_")
  },

  messaging: {
    /* Every call to an SMS or WhatsApp provider gives up after this */
    httpTimeoutMs: positive("MESSAGING_HTTP_TIMEOUT_MS", 10_000),
    /* Provider message ids kept for delivery reports (platform database) */
    receiptRetentionDays: positive("MESSAGE_RECEIPT_RETENTION_DAYS", 90)
  },

  /* Each school brings its own gateway keys (stored encrypted); mock = no real gateway */
  payments: {
    provider: oneOf("PAYMENT_PROVIDER", ["razorpay", "mock"], nodeEnv === "production" ? "razorpay" : "mock")
  },

  /* Online payment orders still waiting are looked up at the gateway after reconcileAfterMinutes,
     and marked EXPIRED after expiryMinutes if nobody paid them (a later capture still settles) */
  paymentOrders: {
    reconcileAfterMinutes: num("PAYMENT_ORDER_RECONCILE_MINUTES", 15),
    expiryMinutes: num("PAYMENT_ORDER_EXPIRY_MINUTES", 24 * 60)
  },

  /* HTML documents (certificates) are printed to PDF by a headless Chrome/Chromium */
  pdf: {
    browserPath: str("PDF_BROWSER_PATH"),
    /* Containers without user namespaces can't run Chrome's sandbox */
    noSandbox: str("PDF_BROWSER_NO_SANDBOX") === "true",
    maxPages: positive("PDF_MAX_PAGES", 3),
    timeoutMs: positive("PDF_TIMEOUT_MS", 20_000)
  },

  /* The worker's probe listener: GET /metrics, /health, /ready (0: off). Internal network only. */
  workerMetricsPort: nonNegative("WORKER_METRICS_PORT", 0),
  sentryDsn: str("SENTRY_DSN"),
  /* OpenTelemetry tracing (common/observability/tracing.js, AR-CQO-1): off unless
     OTEL_ENABLED=true, started by the --import preload. The OTLP/HTTP exporter itself reads
     OTEL_EXPORTER_OTLP_ENDPOINT (or _TRACES_ENDPOINT), _HEADERS, _TIMEOUT and _COMPRESSION. */
  otel: {
    enabled: flag("OTEL_ENABLED"),
    endpoint: str("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") ?? str("OTEL_EXPORTER_OTLP_ENDPOINT"),
    /* Default: school-api for src/server.js, school-worker for src/worker.js */
    serviceName: str("OTEL_SERVICE_NAME"),
    /* Share of new traces kept (0 to 1); a caller's sampled traceparent is always followed */
    sampleRatio: ratio("OTEL_TRACES_SAMPLER_ARG", 1)
  },
  /* GET /metrics needs "Authorization: Bearer <token>"; unset: the endpoint is off */
  metricsToken: str("METRICS_TOKEN")
};

if (config.port > 65535) problems.push(`PORT must be at most 65535 (got ${config.port})`);
/* Explicit production exceptions (productionProblems) */
const allowed = { localStorage: flag("ALLOW_LOCAL_STORAGE"), developmentSettings: flag("ALLOW_DEVELOPMENT_SETTINGS") };

/* Every problem at once, before anything starts */
if (problems.length) {
  throw new Error(`Invalid configuration (see .env.example):\n- ${[...new Set(problems)].join("\n- ")}`);
}

export default config;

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

export const productionProblems = () => {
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
export const productionExceptions = () =>
  config.isProduction
    ? [
        allowed.localStorage && config.storage.driver === "local" && "ALLOW_LOCAL_STORAGE",
        allowed.developmentSettings && "ALLOW_DEVELOPMENT_SETTINGS"
      ].filter(Boolean)
    : [];

/* src/server.js and src/worker.js, before connecting to anything */
export const assertReadyToServe = processName => {
  if (!config.isProduction) return;
  const problems = productionProblems();
  if (problems.length) {
    throw new Error(
      `Refusing to start the ${processName} in production (see docs/OPERATIONS.md, Configuration):\n- ${problems.join("\n- ")}`
    );
  }
};
