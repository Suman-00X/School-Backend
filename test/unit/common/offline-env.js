/* Import this FIRST in a unit test whose code under test loads src/common/config/env.config.js
   (directly or through tenancy, cache, crypto keys…). It makes that load safe and offline:

   - dummy connection strings and secret (assigned, never `||=`: a shell that exports real
     ones must not leak them into a unit test); nothing here connects at import time, and no
     test calls a function that would
   - DOTENV_PATH=/dev/null: dotenv reads an empty file instead of a .env with real databases
   - no Redis, no data-encryption key (keys derive from the dummy JWT secret), silent logs */
process.env.DOTENV_PATH = "/dev/null";
process.env.DOTENV_CONFIG_PATH = "/dev/null";
process.env.DATABASE_URL = "postgres://unit:unit@127.0.0.1:9/unit_offline";
process.env.MONGO_URI = "mongodb://127.0.0.1:9/unit_offline";
process.env.JWT_SECRET = "unit-test-secret-not-a-real-one";
process.env.NODE_ENV = "test";
process.env.APP_ENV = "test";
process.env.LOG_LEVEL = "silent";
for (const key of ["REDIS_URL", "DATA_ENCRYPTION_KEY", "POSTGRES_ADMIN_URL"]) delete process.env[key];
