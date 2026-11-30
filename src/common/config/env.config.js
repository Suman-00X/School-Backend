import dotenv from "dotenv";

dotenv.config({ quiet: true });

const required = ["DATABASE_URL", "MONGO_URI", "JWT_SECRET"];
const missing = required.filter(key => !process.env[key]?.trim());
if (missing.length) {
  throw new Error(`Missing required env: ${missing.join(", ")}. Set them in .env and restart.`);
}

const str = (key, fallback = undefined) => process.env[key]?.trim() || fallback;
const num = (key, fallback) => (process.env[key] ? Number(process.env[key]) : fallback);
const list = key =>
  str(key)
    ? str(key)
        .split(",")
        .map(v => v.trim())
        .filter(Boolean)
    : [];

/* A count or duration that must be a whole number >= 0 (a typo fails at start-up, not later) */
const nonNegative = (key, fallback) => {
  const value = num(key, fallback);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${key} must be a whole number of 0 or more`);
  return value;
};
const oneOf = (key, allowed, fallback) => {
  const value = str(key, fallback);
  if (!allowed.includes(value)) throw new Error(`${key} must be one of ${allowed.join(", ")}`);
  return value;
};

const nodeEnv = str("NODE_ENV", "development");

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
if (
  nodeEnv === "production" &&
  str("ACCESS_LOG") === "file" &&
  Number(process.env.ACCESS_LOG_RETENTION_DAYS ?? 180) > 0 &&
  Number(process.env.ACCESS_LOG_RETENTION_DAYS ?? 180) < 180
) {
  throw new Error(
    "ACCESS_LOG_RETENTION_DAYS must be at least 180 in production (CERT-In Directions 2022), or 0 to keep every file"
  );
}

/* Where each school's database goes. Without {database} every school would resolve to the
   same database, so start-up stops instead. */
const databaseTemplate = (key, baseKey) => {
  const template = str(key, withDatabasePlaceholder(str(baseKey)));
  if (!template?.includes("{database}")) {
    throw new Error(
      str(key)
        ? `${key} must contain {database} (replaced by each school's database name)`
        : `${baseKey} is not a connection string a school's database name can be put into: set ${key} with {database}`
    );
  }
  return template;
};

/* The mock gateway accepts any keys and invents payments: never in production */
if (nodeEnv === "production" && str("PAYMENT_PROVIDER") === "mock") {
  throw new Error("PAYMENT_PROVIDER=mock is not allowed in production. Remove it (Razorpay is the default).");
}

const config = {
  nodeEnv,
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
  /* Public base URL of this API (links in emails, payment callbacks, download URLs) */
  appUrl: str("APP_URL", `http://localhost:${num("PORT", 3000)}`),
  logLevel: str("LOG_LEVEL", nodeEnv === "test" ? "silent" : "info"),
  /* Release identifier on every log line (e.g. the git SHA, set by the deploy) */
  appVersion: str("APP_VERSION", "dev"),
  /* Requests and database queries slower than this are logged as warnings */
  slowRequestMs: num("SLOW_REQUEST_MS", 1000),
  slowQueryMs: num("SLOW_QUERY_MS", 500),
  /* One line per HTTP request for monitoring the API (see logging/accessLog.js) */
  accessLog: {
    mode: str("ACCESS_LOG", { test: "off", production: "stdout" }[nodeEnv] ?? "file"), // file | stdout | off
    dir: str("ACCESS_LOG_DIR", "./logs"),
    /* CERT-In Directions (2022): logs kept 180 days; 0 keeps every file. Production refuses less (below) */
    retentionDays: num("ACCESS_LOG_RETENTION_DAYS", 180),
    /* Exact paths left out, e.g. load-balancer probes: /health,/ready */
    ignore: list("ACCESS_LOG_IGNORE")
  },

  /* The PLATFORM database: the registry of schools (see tenancy/context.js) */
  databaseUrl: str("DATABASE_URL"),
  pgPoolMax: num("PG_POOL_MAX", 10),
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
    maxOpenTenants: num("TENANT_MAX_OPEN", 50),
    poolMaxPerTenant: num("TENANT_POOL_MAX", 5),
    /* A school whose database is behind the code's migrations: refuse (503) | warn | off */
    schemaCheck: str("TENANT_SCHEMA_CHECK", "refuse")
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

  jwtSecret: str("JWT_SECRET"),

  auth: {
    /* Access tokens are short; refresh tokens rotate on every use */
    accessTokenTtlSeconds: num("ACCESS_TOKEN_TTL_SECONDS", 15 * 60),
    refreshTokenTtlDays: num("REFRESH_TOKEN_TTL_DAYS", 30),
    /* Account lockout after repeated wrong passwords */
    maxFailedLogins: num("AUTH_MAX_FAILED_LOGINS", 5),
    lockoutMinutes: num("AUTH_LOCKOUT_MINUTES", 15),
    /* Sign-in and reset requests per IP + email (refresh and links: 5× per IP) */
    rateLimitWindowMs: num("AUTH_RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000),
    rateLimitMax: num("AUTH_RATE_LIMIT_MAX", 10),
    /* Each request compares the token with the stored account (status, role), cached this
       long per user; 0 reads the database on every request (common/auth/accountState.js) */
    accountStateTtlSeconds: nonNegative("ACCOUNT_STATE_TTL_SECONDS", 30)
  },
  /* Public URL of the web app (links in invitation and password-reset emails) */
  webAppUrl: str("WEB_APP_URL", str("APP_URL", `http://localhost:${num("PORT", 3000)}`)),
  /* 32 bytes (hex or base64) for encrypting sensitive fields; required in production */
  dataEncryptionKey: str("DATA_ENCRYPTION_KEY"),

  allowedOrigins: list("ALLOWED_ORIGINS"),
  /* General limits (common/http/security.js): requests without a valid token per IP, and
     signed-in requests per school and user, in each window */
  rateLimitWindowMs: num("RATE_LIMIT_WINDOW_MS", 15 * 60 * 1000),
  rateLimitMax: num("RATE_LIMIT_MAX", 1000),
  rateLimitUserMax: num("RATE_LIMIT_USER_MAX", 1200),

  storage: {
    driver: str("STORAGE_DRIVER", "local"), // local | s3
    localDir: str("STORAGE_LOCAL_DIR", "./storage"),
    s3Bucket: str("S3_BUCKET"),
    s3Region: str("S3_REGION", "ap-south-1"),
    s3Endpoint: str("S3_ENDPOINT"),
    /* Server-side encryption of stored files: AES256 (S3-managed keys), aws:kms (with
       S3_SSE_KMS_KEY_ID, or the account's default key), or none. Default: AES256 on AWS,
       none with S3_ENDPOINT (MinIO, R2… may refuse the header; encrypt the bucket there) */
    s3ServerSideEncryption: str("S3_SSE"),
    s3KmsKeyId: str("S3_SSE_KMS_KEY_ID"),
    maxUploadBytes: num("MAX_UPLOAD_BYTES", 10 * 1024 * 1024)
  },

  email: {
    driver: str("EMAIL_DRIVER", nodeEnv === "production" ? "smtp" : "console"), // smtp | console | memory
    smtpUrl: str("SMTP_URL"),
    from: str("EMAIL_FROM", "School <no-reply@example.com>")
  },

  sms: {
    driver: str("SMS_DRIVER", "console"), // http | console | memory
    httpUrl: str("SMS_HTTP_URL"),
    apiKey: str("SMS_API_KEY"),
    senderId: str("SMS_SENDER_ID", "SCHOOL")
  },

  /* Each school brings its own gateway keys (stored encrypted); mock = no real gateway */
  payments: {
    provider: str("PAYMENT_PROVIDER", nodeEnv === "production" ? "razorpay" : "mock") // razorpay | mock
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
    maxPages: num("PDF_MAX_PAGES", 3),
    timeoutMs: num("PDF_TIMEOUT_MS", 20_000)
  },

  sentryDsn: str("SENTRY_DSN"),
  /* GET /metrics needs "Authorization: Bearer <token>"; unset: the endpoint is off */
  metricsToken: str("METRICS_TOKEN")
};

export default config;

/* What an API or worker process refuses to start with in production. Scripts (migrations,
   backups, school creation) import this module too and are not held to these. */
export const productionProblems = () => {
  const problems = [];
  /* Durable jobs, shared revocation markers, sign-in throttles and rate limits (AUD-011, AUD-042):
     no in-process fallback in production (docs/DECISIONS.md AR-A2-1) */
  if (!config.redisUrl) problems.push("REDIS_URL is required (durable background jobs and the shared cache)");
  return problems;
};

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
